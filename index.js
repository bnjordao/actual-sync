import fs from "fs";
import actualClient from "@actual-app/api";
import {
    getTransactions as getEdenredTransactions,
    submit2faCode as submitEdenred2faCode,
    triggerAuth as triggerEdenredAuth
} from "actual-edenred";
import { getTransactions as getT212Transactions } from "actual-t212";
import dayjs from "dayjs";
import { getConfig } from "./config.js";
import { loadState, saveState } from "./state.js";
import { subscribeUmsgTopic } from "./umsg.js";

// Keep stdout strictly for the final JSON summary; send all logs to stderr.
console.log = console.error;
console.info = console.error;

function logImportResult(label, result) {
    console.log(`  ${label}: added ${result.added.length}, updated ${result.updated.length}`);
    for (const err of result.errors || []) {
        console.warn(`  Import warning (${label}): ${err.message}`);
    }
}

function countUncategorizedInTransactions(transactions) {
    let count = 0;
    for (const tx of transactions) {
        if (tx.transfer_id) {
            continue;
        }
        if (tx.is_parent && Array.isArray(tx.subtransactions)) {
            for (const sub of tx.subtransactions) {
                if (!sub.transfer_id && !sub.category) {
                    count++;
                }
            }
        } else if (!tx.category) {
            count++;
        }
    }
    return count;
}

async function countUncategorizedTransactions() {
    const accounts = await actualClient.getAccounts();
    const openBudgetAccounts = accounts.filter(a => !a.closed && !a.offbudget);
    const endDate = dayjs().format("YYYY-MM-DD");

    let total = 0;
    for (const account of openBudgetAccounts) {
        const txs = await actualClient.getTransactions(account.id, "1900-01-01", endDate);
        total += countUncategorizedInTransactions(txs);
    }
    return total;
}

function isEdenredAuthError(error) {
    return error?.status === 401 || error?.status === 403 || /HTTP (401|403)/.test(error?.message || "");
}

async function authenticateEdenred(config, state) {
    if (!config.edenred.email || !config.edenred.password) {
        throw new Error("Edenred token is missing or expired, and EDENRED_EMAIL / EDENRED_PASSWORD are not set.");
    }
    if (!config.umsg.url) {
        throw new Error("Edenred 2FA requires UMSG_URL to listen for the OTP code.");
    }

    // Subscribe before triggering auth so fast email delivery cannot race ahead of the listener.
    const sub = await subscribeUmsgTopic({
        url: config.umsg.url,
        topic: config.edenred.otpTopic,
        token: config.umsg.token,
        timeoutMs: config.edenred.otpTimeoutMs
    });

    try {
        console.log("Triggering Edenred authentication...");
        const challengeId = await triggerEdenredAuth({
            email: config.edenred.email,
            password: config.edenred.password
        });

        console.log(`Waiting for Edenred 2FA code on umsg topic "${config.edenred.otpTopic}"...`);
        const code = await sub.nextMessage;
        const token = await submitEdenred2faCode({
            email: config.edenred.email,
            password: config.edenred.password,
            challengeId,
            code
        });

        state.edenred.token = token;
        saveState(config.actual.dataDir, state);
        return token;
    } finally {
        sub.close();
    }
}

async function syncEdenred(config, state) {
    console.log("Fetching Edenred transactions...");
    let token = state.edenred.token || config.edenred.token;
    let data;

    if (token) {
        try {
            data = await getEdenredTransactions({ token, cards: config.edenred.cards });
        } catch (error) {
            if (!isEdenredAuthError(error)) {
                throw error;
            }
            console.warn("Edenred token expired; re-authenticating...");
            token = await authenticateEdenred(config, state);
            data = await getEdenredTransactions({ token, cards: config.edenred.cards });
        }
    } else {
        token = await authenticateEdenred(config, state);
        data = await getEdenredTransactions({ token, cards: config.edenred.cards });
    }

    let added = 0;
    for (const card of data.cards) {
        const result = await actualClient.importTransactions(card.actualAccountId, card.transactions);
        logImportResult(card.cardName, result);
        added += result.added.length;
    }
    return added;
}

async function syncTrading212(config, state) {
    const lookbackDays = config.t212.lookbackDays;
    const fromDate = state.t212.lastSync
        ? dayjs(state.t212.lastSync).subtract(lookbackDays, "day").toISOString()
        : config.t212.initialFromDate ||
          dayjs().subtract(Math.max(30, lookbackDays), "day").toISOString();
    const toDate = new Date().toISOString();

    console.log(`Fetching Trading212 transactions (${fromDate} -> ${toDate})...`);
    const transactions = await getT212Transactions({
        token: config.t212.token,
        accountId: config.t212.accountId,
        fromDate,
        toDate
    });

    const result = await actualClient.importTransactions(config.t212.accountId, transactions);
    logImportResult("Trading212", result);

    state.t212.lastSync = toDate;
    saveState(config.actual.dataDir, state);

    return result.added.length;
}

async function run() {
    console.log(`\n=== Actual Sync started at ${new Date().toISOString()} ===\n`);
    const config = getConfig();

    const summary = {
        ok: false,
        uncategorized: null,
        sources: {
            edenred: { enabled: config.edenred.enabled, added: null, error: null },
            t212: { enabled: config.t212.enabled, added: null, error: null },
            bankSync: { enabled: config.actual.runBankSync, ok: null, error: null }
        },
        fatalError: null
    };

    if (!config.actual.serverURL || !config.actual.password || !config.actual.budgetId) {
        const msg = "Missing Actual Budget configuration (ACTUAL_SERVER_URL, ACTUAL_PASSWORD, ACTUAL_BUDGET_ID).";
        console.error(msg);
        summary.fatalError = msg;
        return summary;
    }

    if (!fs.existsSync(config.actual.dataDir)) {
        fs.mkdirSync(config.actual.dataDir, { recursive: true });
    }

    const state = loadState(config.actual.dataDir);
    let errorCount = 0;
    let actualInitialized = false;

    try {
        console.log(`Connecting to Actual Budget at ${config.actual.serverURL}...`);
        await actualClient.init({
            dataDir: config.actual.dataDir,
            serverURL: config.actual.serverURL,
            password: config.actual.password
        });
        actualInitialized = true;

        console.log(`Downloading budget ${config.actual.budgetId}...`);
        await actualClient.downloadBudget(config.actual.budgetId);

        if (config.edenred.enabled) {
            try {
                summary.sources.edenred.added = await syncEdenred(config, state);
            } catch (error) {
                const msg = error.message || String(error);
                console.error(`Error syncing Edenred: ${msg}`);
                summary.sources.edenred.error = msg;
                errorCount++;
            }
        } else {
            console.log("Edenred not configured; skipping.");
        }

        if (config.t212.enabled) {
            try {
                summary.sources.t212.added = await syncTrading212(config, state);
            } catch (error) {
                const msg = error.message || String(error);
                console.error(`Error syncing Trading212: ${msg}`);
                summary.sources.t212.error = msg;
                errorCount++;
            }
        } else {
            console.log("Trading212 not configured; skipping.");
        }

        if (config.actual.runBankSync) {
            try {
                console.log("Running Actual bank sync for linked accounts...");
                await actualClient.runBankSync();
                summary.sources.bankSync.ok = true;
            } catch (error) {
                const msg = error.message || String(error);
                console.error(`Error during Bank sync: ${msg}`);
                summary.sources.bankSync.ok = false;
                summary.sources.bankSync.error = msg;
                errorCount++;
            }
        }

        console.log("Syncing budget changes with Actual server...");
        await actualClient.sync();

        summary.uncategorized = await countUncategorizedTransactions();
        console.log(`Uncategorized transactions (open on-budget accounts): ${summary.uncategorized}`);

        summary.ok = errorCount === 0;
        console.log(`\nSync finished at ${new Date().toISOString()} (${errorCount} error(s)).`);
        return summary;
    } catch (error) {
        const msg = error.message || String(error);
        console.error("Fatal error during sync:", msg);
        summary.fatalError = msg;
        return summary;
    } finally {
        if (actualInitialized) {
            try {
                await actualClient.shutdown();
            } catch {
                // Ignore cleanup error if already closed
            }
        }
    }
}

const summary = await run();
process.stdout.write(JSON.stringify(summary) + "\n");
process.exit(summary.ok ? 0 : 1);
