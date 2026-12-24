// Minimal Gmail REST client. Every listing is filtered to one label; the
// service never lists or searches the rest of the mailbox.

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export class HistoryExpiredError extends Error {
  constructor() {
    super("Gmail history position is too old");
    this.name = "HistoryExpiredError";
  }
}

export class GmailError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "GmailError";
    this.status = status;
  }
}

export function createGmailClient({ tokens, fetchImpl = fetch }) {
  async function request(path, params = {}, retried = false) {
    const url = new URL(`${API}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue;
      for (const v of Array.isArray(value) ? value : [value]) url.searchParams.append(key, String(v));
    }
    const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${await tokens.get()}` } });
    if (res.status === 401 && !retried) {
      tokens.invalidate();
      return request(path, params, true);
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new GmailError(res.status, `Gmail ${path.split("/")[1]} failed: ${res.status} ${body.error?.status || ""}`.trim());
    }
    return res.json();
  }

  return {
    /** Id of the label named `name` (case-insensitive). */
    async findLabelId(name) {
      const { labels = [] } = await request("/labels");
      const label = labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
      if (!label) throw new GmailError(404, `Gmail label "${name}" was not found. Create it and a filter that applies it.`);
      return label.id;
    },

    async getHistoryId() {
      const { historyId } = await request("/profile");
      return String(historyId);
    },

    /** Ids of labelled messages matching `query`, newest first. */
    async listLabelMessageIds(labelId, query) {
      const ids = [];
      let pageToken;
      do {
        const page = await request("/messages", { labelIds: labelId, q: query, maxResults: 100, pageToken });
        for (const m of page.messages ?? []) ids.push(m.id);
        pageToken = page.nextPageToken;
      } while (pageToken);
      return ids;
    },

    /**
     * Messages added to the label since `startHistoryId`. Reads every page: each
     * one reports the mailbox's current position, so stopping early and saving
     * it would skip the unread pages for good.
     * @returns {{ ids: string[], historyId: string }}
     */
    async listLabelHistory(labelId, startHistoryId) {
      const ids = new Set();
      let pageToken;
      let historyId = String(startHistoryId);
      do {
        let page;
        try {
          page = await request("/history", {
            startHistoryId,
            labelId,
            historyTypes: ["messageAdded", "labelAdded"],
            maxResults: 500,
            pageToken,
          });
        } catch (err) {
          if (err.status === 404) throw new HistoryExpiredError();
          throw err;
        }
        for (const h of page.history ?? []) {
          for (const { message } of h.messagesAdded ?? []) {
            // Gmail filtered by label already and may omit labelIds here. Keep
            // every id; the worker checks its current labels before reading it.
            if (message?.id) ids.add(message.id);
          }
          for (const { message, labelIds } of h.labelsAdded ?? []) {
            if (labelIds?.includes(labelId)) ids.add(message.id);
          }
        }
        if (page.historyId) historyId = String(page.historyId);
        pageToken = page.nextPageToken;
      } while (pageToken);
      return { ids: [...ids], historyId };
    },

    /** Labels and size only, no headers or content; null if it no longer exists. */
    async getMessageInfo(id) {
      try {
        const msg = await request(`/messages/${encodeURIComponent(id)}`, { format: "minimal", fields: "id,labelIds,sizeEstimate" });
        return { id: msg.id, labelIds: msg.labelIds ?? [], sizeEstimate: msg.sizeEstimate ?? 0 };
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },

    /** Raw RFC 822 message, or null if it no longer exists. */
    async getRawMessage(id) {
      try {
        const msg = await request(`/messages/${encodeURIComponent(id)}`, { format: "raw" });
        return { id: msg.id, labelIds: msg.labelIds ?? [], raw: msg.raw ?? "", sizeEstimate: msg.sizeEstimate ?? 0 };
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },
  };
}
