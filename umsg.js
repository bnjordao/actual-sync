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
