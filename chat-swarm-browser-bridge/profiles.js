(() => {
  const profiles = Object.freeze({
    production: Object.freeze({ id: "production", label: "PROD", baseUrl: "http://127.0.0.1:7676", workerScope: "worker-01–worker-03" }),
    test: Object.freeze({ id: "test", label: "TEST", baseUrl: "http://127.0.0.1:7677", workerScope: "worker-04–worker-05" }),
  });

  const normalizeBaseUrl = (value) => String(value || "").trim().replace(/\/+$/, "");
  const profileForBaseUrl = (value) => Object.values(profiles).find((profile) => profile.baseUrl === normalizeBaseUrl(value)) || null;
  const profileById = (value) => profiles[String(value || "").trim().toLowerCase()] || null;

  globalThis.ChatSwarmRuntimeProfiles = profiles;
  globalThis.chatSwarmProfileById = profileById;
  globalThis.chatSwarmProfileForBaseUrl = profileForBaseUrl;
})();
