export function getConfig() {
    const edenredCards = [];
    if (process.env.ACTUAL_ACCOUNT_REFEICAO) {
        edenredCards.push({
            name: "Edenred Refeição",
            cardId: process.env.EDENRED_CARD_ID_REFEICAO ? Number(process.env.EDENRED_CARD_ID_REFEICAO) : null,
            actualAccountId: process.env.ACTUAL_ACCOUNT_REFEICAO
        });
    }
    if (process.env.ACTUAL_ACCOUNT_FLEXIVEL) {
        edenredCards.push({
            name: "Edenred Flexível",
            cardId: process.env.EDENRED_CARD_ID_FLEXIVEL ? Number(process.env.EDENRED_CARD_ID_FLEXIVEL) : null,
            actualAccountId: process.env.ACTUAL_ACCOUNT_FLEXIVEL
        });
    }

    const t212AccountId = process.env.T212_ACTUAL_ACCOUNT_ID || process.env.ACTUAL_ACCOUNT_T212 || null;
    const rawLookbackDays = process.env.T212_LOOKBACK_DAYS;
    const parsedLookbackDays =
        rawLookbackDays !== undefined && rawLookbackDays !== ""
            ? Number(rawLookbackDays)
            : 30;
    const t212LookbackDays = Number.isFinite(parsedLookbackDays) && parsedLookbackDays >= 0
        ? parsedLookbackDays
        : 30;
    const hasEdenredAuth = Boolean(
        process.env.EDENRED_TOKEN ||
        (process.env.EDENRED_EMAIL && process.env.EDENRED_PASSWORD)
    );

    return {
        actual: {
            serverURL: process.env.ACTUAL_SERVER_URL,
            password: process.env.ACTUAL_PASSWORD,
            budgetId: process.env.ACTUAL_BUDGET_ID,
            dataDir: process.env.DATA_DIR || "./data",
            runBankSync: process.env.ACTUAL_RUN_BANK_SYNC !== "false" && process.env.ACTUAL_RUN_BANK_SYNC !== "0"
        },
        edenred: {
            enabled: Boolean(hasEdenredAuth && edenredCards.length > 0),
            token: process.env.EDENRED_TOKEN || null,
            email: process.env.EDENRED_EMAIL || null,
            password: process.env.EDENRED_PASSWORD || null,
            otpTopic: process.env.UMSG_EDENRED_OTP_TOPIC || "edenred-otp",
            otpTimeoutMs: Number(process.env.EDENRED_OTP_TIMEOUT_MS || 300_000),
            cards: edenredCards
        },
        t212: {
            enabled: Boolean(process.env.T212_TOKEN && t212AccountId),
            token: process.env.T212_TOKEN || null,
            accountId: t212AccountId,
            initialFromDate: process.env.T212_INITIAL_FROM_DATE || null,
            lookbackDays: t212LookbackDays
        },
        umsg: {
            url: process.env.UMSG_URL || null,
            token: process.env.UMSG_TOKEN || null
        }
    };
}
