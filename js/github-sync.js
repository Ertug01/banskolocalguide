/* ==========================================================================
   GitHub Sync — tiny client for the GitHub REST "Contents" API
   Commits data/places.json + images in assets/uploads/ straight to the repo.
   The Personal Access Token is stored ONLY in this browser's localStorage.
   ========================================================================== */
(function (global) {
  "use strict";

  const API = "https://api.github.com";
  const SETTINGS_KEY = "blg:gh-settings";
  const TOKEN_KEY = "blg:gh-token";

  const DEFAULTS = Object.freeze({
    owner: "ertug01",
    repo: "banskolocalguide",
    branch: "main",
    autoPublish: false,
  });

  /* ---------- Base64 helpers (UTF-8 safe) ---------- */
  function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }
  function utf8ToBase64(str) {
    return bytesToBase64(new TextEncoder().encode(str));
  }
  function base64ToUtf8(b64) {
    const bin = atob(String(b64).replace(/\s/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = () => reject(reader.error || new Error("Could not read file"));
      reader.readAsDataURL(blob);
    });
  }

  /* ---------- Settings persistence ---------- */
  function loadSettings() {
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"); } catch { saved = {}; }
    let token = "";
    try { token = localStorage.getItem(TOKEN_KEY) || ""; } catch { token = ""; }
    return { ...DEFAULTS, ...saved, token };
  }
  function saveSettings({ owner, repo, branch, autoPublish, token }) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ owner, repo, branch, autoPublish: !!autoPublish }));
    if (token) localStorage.setItem(TOKEN_KEY, token);
  }
  function forgetToken() {
    localStorage.removeItem(TOKEN_KEY);
  }

  /* ---------- Error type ---------- */
  class GitHubError extends Error {
    constructor(message, status, details) {
      super(message);
      this.name = "GitHubError";
      this.status = status;
      this.details = details;
    }
  }

  function friendlyError(status, body, path) {
    const apiMsg = body && body.message ? body.message : "";
    switch (status) {
      case 401: return "GitHub rejected the token (invalid or expired). Paste a fresh token in Sync Settings.";
      case 403:
        if (/rate limit/i.test(apiMsg)) return "GitHub API rate limit reached. Please wait a few minutes and try again.";
        return "Token doesn't have permission. It needs \"Contents: Read and write\" on this repository.";
      case 404: return `Not found${path ? ` (${path})` : ""}. Check owner / repo / branch, and that the token has access to this repository.`;
      case 409: return "The branch changed while saving (conflict). Please try Publish again.";
      case 422: return `GitHub rejected the request: ${apiMsg || "validation failed"}.`;
      default: return apiMsg ? `GitHub error ${status}: ${apiMsg}` : `GitHub request failed (${status || "network error"}).`;
    }
  }

  /* ---------- Client ---------- */
  class GitHubSync {
    constructor(settings = {}) {
      this.update(settings);
    }

    update({ owner, repo, branch, token, autoPublish } = {}) {
      this.owner = (owner || DEFAULTS.owner).trim();
      this.repo = (repo || DEFAULTS.repo).trim();
      this.branch = (branch || DEFAULTS.branch).trim();
      this.token = (token || "").trim();
      this.autoPublish = !!autoPublish;
    }

    get configured() {
      return !!(this.owner && this.repo && this.branch && this.token);
    }

    get repoUrl() {
      return `https://github.com/${this.owner}/${this.repo}`;
    }

    rawUrl(path) {
      return `https://raw.githubusercontent.com/${this.owner}/${this.repo}/${encodeURIComponent(this.branch)}/${encodePath(path)}`;
    }

    async request(method, url, { body, accept, path } = {}) {
      // (API version header omitted on purpose: default is 2022-11-28 and it keeps CORS preflights simple)
      const headers = { Accept: accept || "application/vnd.github+json" };
      if (this.token) headers.Authorization = `Bearer ${this.token}`;
      if (body !== undefined) headers["Content-Type"] = "application/json";

      let res;
      try {
        res = await fetch(url.startsWith("http") ? url : API + url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          cache: "no-store", // never reuse a cached SHA
        });
      } catch (err) {
        throw new GitHubError("Network error — check your internet connection.", 0, err);
      }

      if (res.status === 204) return null;
      const isRaw = accept && accept.includes("raw");
      const payload = isRaw && res.ok ? await res.text() : await res.json().catch(() => null);
      if (!res.ok) throw new GitHubError(friendlyError(res.status, payload, path), res.status, payload);
      return payload;
    }

    contentsUrl(path) {
      return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${encodePath(path)}`;
    }

    /** Verify token + repo + branch. Returns repo metadata. */
    async verify() {
      if (!this.token) throw new GitHubError("No token set.", 0);
      const repo = await this.request("GET", `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`, { path: `${this.owner}/${this.repo}` });
      await this.request("GET", `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/branches/${encodeURIComponent(this.branch)}`, { path: `branch "${this.branch}"` });
      return { fullName: repo.full_name, private: repo.private, canPush: repo.permissions ? !!repo.permissions.push : null };
    }

    /** Returns the file SHA, or null if it doesn't exist. */
    async getSha(path) {
      try {
        const meta = await this.request("GET", `${this.contentsUrl(path)}?ref=${encodeURIComponent(this.branch)}`, { path });
        return meta && !Array.isArray(meta) ? meta.sha : null;
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    }

    /** Fetch the latest committed JSON straight from the repo (no Pages delay). */
    async getJson(path) {
      const text = await this.request("GET", `${this.contentsUrl(path)}?ref=${encodeURIComponent(this.branch)}`, {
        accept: "application/vnd.github.raw+json",
        path,
      });
      return typeof text === "string" ? JSON.parse(text) : text;
    }

    /** Create or update a file. `base64` must already be Base64-encoded. */
    async putFile(path, base64, message) {
      const attempt = async () => {
        const sha = await this.getSha(path);
        const body = { message, content: base64, branch: this.branch };
        if (sha) body.sha = sha;
        return this.request("PUT", this.contentsUrl(path), { body, path });
      };
      try {
        return await attempt();
      } catch (err) {
        if (err.status === 409 || err.status === 422) return attempt(); // stale SHA → refetch once
        throw err;
      }
    }

    /** Delete a file (silently succeeds if it's already gone). */
    async deleteFile(path, message) {
      const sha = await this.getSha(path);
      if (!sha) return null;
      try {
        return await this.request("DELETE", this.contentsUrl(path), { body: { message, sha, branch: this.branch }, path });
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    }

    /**
     * Publish everything in a safe order:
     *   1) upload new images  2) delete removed images  3) commit places.json last
     * so the live JSON never references an image that isn't in the repo yet.
     */
    async publish({ jsonPath = "data/places.json", json, uploads = [], deletes = [], onProgress } = {}) {
      if (!this.configured) throw new GitHubError("GitHub is not connected.", 0);
      const total = uploads.length + deletes.length + 1;
      let step = 0;
      const tick = (label) => onProgress && onProgress({ step: ++step, total, label });

      for (const u of uploads) {
        tick(`Uploading ${u.path.split("/").pop()}`);
        await this.putFile(u.path, u.base64, `CMS: upload ${u.path}`);
      }
      for (const path of deletes) {
        tick(`Removing ${path.split("/").pop()}`);
        await this.deleteFile(path, `CMS: delete ${path}`);
      }
      tick("Saving places.json");
      const result = await this.putFile(jsonPath, utf8ToBase64(json), `CMS: update ${jsonPath} (${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC)`);
      return { commit: result && result.commit ? result.commit : null };
    }
  }

  function encodePath(path) {
    return String(path).replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
  }

  global.GitHubSync = GitHubSync;
  global.GitHubSyncUtils = { utf8ToBase64, base64ToUtf8, blobToBase64, loadSettings, saveSettings, forgetToken, DEFAULTS, GitHubError };
})(window);
