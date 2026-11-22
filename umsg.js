function truncateUtf8(str, maxBytes) {
    const buf = Buffer.from(str, "utf8");
    if (buf.length <= maxBytes) {
        return str;
    }
    let end = maxBytes;
    while (end > 0 && (buf[end] & 0xc0) === 0x80) {
        end--;
    }
    return buf.subarray(0, end).toString("utf8");
}

export async function subscribeUmsgTopic({ url, topic, token, timeoutMs = 300_000 }) {
    if (!url || !topic) {
        throw new Error("umsg URL and topic are required to subscribe.");
    }

    const endpoint = `${url.replace(/\/+$/, "")}/${encodeURIComponent(topic)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error(`Timed out waiting for umsg message on "${topic}"`)), timeoutMs);

    const headers = { "Accept": "text/event-stream" };
    if (token) {
        headers["Authorization"] = `Bearer ${token}`;
    }

    const response = await fetch(endpoint, { headers, signal: controller.signal });
    if (!response.ok || !response.body) {
        clearTimeout(timer);
        throw new Error(`Failed to subscribe to umsg topic "${topic}" (HTTP ${response.status})`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();

    const close = () => {
        clearTimeout(timer);
        controller.abort();
        reader.cancel().catch(() => {});
    };

    const nextMessage = (async () => {
        let buffer = "";
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) {
                    throw new Error(`umsg SSE stream for "${topic}" closed before receiving a message.`);
                }

                buffer += decoder.decode(value, { stream: true });
                const frames = buffer.split(/\r?\n\r?\n/);
                buffer = frames.pop() ?? "";

                for (const frame of frames) {
                    const dataLines = frame
                        .split(/\r?\n/)
                        .filter(line => line.startsWith("data:"))
                        .map(line => line.slice(5).trimStart());

                    if (dataLines.length === 0) {
                        continue;
                    }

                    const raw = dataLines.join("\n");
                    try {
                        const parsed = JSON.parse(raw);
                        if (typeof parsed.msg === "string" && parsed.msg.trim()) {
                            return parsed.msg.trim();
                        }
                    } catch {
                        if (raw.trim()) {
                            return raw.trim();
                        }
                    }
                }
            }
        } finally {
            close();
        }
    })();

    return { nextMessage, close };
}

export async function sendUmsgNotification({ url, topic, token, title, message, priority = "default" }) {
    if (!url || !topic) {
        console.log("umsg is not configured (UMSG_URL / UMSG_TOPIC missing); skipping notification.");
        return false;
    }

    const endpoint = `${url.replace(/\/+$/, "")}/${encodeURIComponent(topic)}`;
    const headers = {
        "Title": truncateUtf8(title, 64),
        "Priority": priority
    };

    if (token) {
        headers["Authorization"] = `Bearer ${token}`;
    }

    try {
        const response = await fetch(endpoint, {
            method: "POST",
            headers,
            body: truncateUtf8(message, 128)
        });

        if (!response.ok) {
            const body = await response.text().catch(() => "");
            console.error(`umsg notification failed (${response.status} ${response.statusText}): ${body}`);
            return false;
        }

        console.log(`umsg notification sent to ${endpoint}.`);
        return true;
    } catch (error) {
        console.error("Failed to send umsg notification:", error.message || error);
        return false;
    }
}
