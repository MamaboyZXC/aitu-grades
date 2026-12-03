/**
 * AITU SIGNAL // Microsoft Entra ID (MSAL.js) Authentication Module
 * -----------------------------------------------------------------
 * Готово к публикации на Microsoft Azure Static Web Apps / App Service.
 *
 * ЧТОБЫ ВКЛЮЧИТЬ ВХОД ДЛЯ ВСЕХ СТУДЕНТОВ AITU НА AZURE:
 * 1. Откройте Azure Portal (portal.azure.com) -> Microsoft Entra ID -> App registrations -> New registration.
 * 2. Supported account types: выберите "Accounts in any organizational directory (Multitenant)"
 *    (или "Any organizational directory and personal Microsoft accounts").
 * 3. Redirect URI (тип Single-page application / SPA):
 *    - Для локального теста: http://localhost:8000/
 *    - Для Azure Static Web Apps: https://<ваш-домен>.azurestaticapps.net/
 * 4. Скопируйте Application (client) ID и вставьте ниже в DEFAULT_CLIENT_ID.
 */

const AITU_AUTH_DEFAULTS = {
  // Application (client) ID приложения aitu-signal-grades из Microsoft Entra ID
  DEFAULT_CLIENT_ID: "eb2c764e-87d7-4465-b26d-0f81059d83d6",

  // Directory (tenant) ID Astana IT University — вход напрямую через тенант AITU
  DEFAULT_TENANT: "158f15f3-83e0-4906-824c-69bdc50d9d61",

  // Обязательный домен университетской почты AITU
  ALLOWED_DOMAIN: "astanait.edu.kz",

  // Разрешения Microsoft Graph (профиль + почта)
  SCOPES: ["User.Read", "openid", "profile", "email"]
};

const STORAGE_KEYS = {
  CLIENT_ID: "aitu_signal_azure_client_id",
  TENANT: "aitu_signal_azure_tenant",
  STRICT_DOMAIN: "aitu_signal_strict_domain",
  SESSION: "aitu_signal_user_session"
};

window.AituAuth = (function () {
  let msalInstance = null;

  function getConfig() {
    const storedClientId = localStorage.getItem(STORAGE_KEYS.CLIENT_ID) || "";
    const storedTenant = localStorage.getItem(STORAGE_KEYS.TENANT) || "";
    const storedStrict = localStorage.getItem(STORAGE_KEYS.STRICT_DOMAIN);

    const clientId = (AITU_AUTH_DEFAULTS.DEFAULT_CLIENT_ID || storedClientId).trim();
    const tenant = (storedTenant || AITU_AUTH_DEFAULTS.DEFAULT_TENANT).trim();
    const strictDomain = storedStrict === null ? true : storedStrict === "true";

    // Redirect URI указывает на корень текущего хоста (поддерживает и localhost, и Azure URL)
    const redirectUri = window.location.origin + "/";

    return {
      clientId,
      tenant,
      strictDomain,
      allowedDomain: AITU_AUTH_DEFAULTS.ALLOWED_DOMAIN,
      redirectUri,
      authority: `https://login.microsoftonline.com/${tenant}`,
      scopes: AITU_AUTH_DEFAULTS.SCOPES
    };
  }

  function saveRuntimeConfig({ clientId, tenant, strictDomain }) {
    if (typeof clientId === "string") {
      const cleaned = clientId.trim();
      if (cleaned) localStorage.setItem(STORAGE_KEYS.CLIENT_ID, cleaned);
      else localStorage.removeItem(STORAGE_KEYS.CLIENT_ID);
    }
    if (typeof tenant === "string" && tenant.trim()) {
      localStorage.setItem(STORAGE_KEYS.TENANT, tenant.trim());
    }
    if (typeof strictDomain === "boolean") {
      localStorage.setItem(STORAGE_KEYS.STRICT_DOMAIN, String(strictDomain));
    }
    msalInstance = null; // пересоздать MSAL с новыми настройками
  }

  function isConfigured() {
    return Boolean(getConfig().clientId);
  }

  function getMsalInstance() {
    const cfg = getConfig();
    if (!cfg.clientId) {
      throw new Error("NOT_CONFIGURED");
    }
    if (typeof msal === "undefined") {
      throw new Error("MSAL_LIB_MISSING");
    }
    if (!msalInstance) {
      msalInstance = new msal.PublicClientApplication({
        auth: {
          clientId: cfg.clientId,
          authority: cfg.authority,
          redirectUri: cfg.redirectUri,
          postLogoutRedirectUri: cfg.redirectUri,
          navigateToLoginRequestUrl: false
        },
        cache: {
          cacheLocation: "localStorage",
          storeAuthStateInCookie: false
        }
      });
    }
    return msalInstance;
  }

  function validateUniversityEmail(email) {
    const cfg = getConfig();
    if (!email) return false;
    if (!cfg.strictDomain) return true;
    const normalized = String(email).toLowerCase().trim();
    return normalized.endsWith("@" + cfg.allowedDomain);
  }

  function extractInitials(name, email) {
    const source = (name || email || "ST").trim();
    const parts = source.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return source.substring(0, 2).toUpperCase();
  }

  async function fetchMicrosoftProfile(accessToken) {
    try {
      const res = await fetch("https://graph.microsoft.com/v1.0/me", {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      return null;
    }
  }

  async function fetchMicrosoftPhoto(accessToken) {
    try {
      const res = await fetch("https://graph.microsoft.com/v1.0/me/photo/$value", {
        headers: { Authorization: `Bearer ${accessToken}` }
      });
      if (!res.ok) return null;
      const blob = await res.blob();
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(blob);
      });
    } catch (e) {
      return null;
    }
  }

  async function buildAndSaveSession(authResult) {
    const account = authResult.account;
    const email = (account.username || "").toLowerCase();

    if (!validateUniversityEmail(email)) {
      // Отклоняем не-университетский аккаунт и чистим кэш
      clearSession();
      throw new Error(`DOMAIN_MISMATCH:${email}`);
    }

    let displayName = account.name || email.split("@")[0];
    let department = "Astana IT University";
    let studentId = email.split("@")[0];
    let photoUrl = null;

    if (authResult.accessToken) {
      const profile = await fetchMicrosoftProfile(authResult.accessToken);
      if (profile) {
        displayName = profile.displayName || displayName;
        department = profile.department || profile.jobTitle || department;
        studentId = profile.mailNickname || studentId;
      }
      photoUrl = await fetchMicrosoftPhoto(authResult.accessToken);
    }

    const session = {
      mode: "microsoft",
      name: displayName,
      email: email,
      studentId: studentId,
      department: department,
      initials: extractInitials(displayName, email),
      photoUrl: photoUrl,
      tenantId: account.tenantId || "",
      homeAccountId: account.homeAccountId || "",
      authenticatedAt: new Date().toISOString()
    };

    localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));
    return session;
  }

  /**
   * Обрабатывает возврат после Microsoft loginRedirect.
   * Вызывается при загрузке страницы логина.
   */
  async function handleRedirectResponse() {
    if (!isConfigured() || typeof msal === "undefined") {
      return null;
    }
    const instance = getMsalInstance();
    const response = await instance.handleRedirectPromise();
    if (response && response.account) {
      instance.setActiveAccount(response.account);
      return await buildAndSaveSession(response);
    }
    return null;
  }

  /**
   * Запуск авторизации через Microsoft Entra ID (с подсказкой домена @astanait.edu.kz).
   */
  async function signInWithMicrosoft(usePopup = false) {
    const cfg = getConfig();
    const instance = getMsalInstance();

    const loginRequest = {
      scopes: cfg.scopes,
      prompt: "select_account",
      domainHint: cfg.allowedDomain
    };

    if (usePopup) {
      const response = await instance.loginPopup(loginRequest);
      if (response && response.account) {
        instance.setActiveAccount(response.account);
        return await buildAndSaveSession(response);
      }
      return null;
    } else {
      await instance.loginRedirect(loginRequest);
      return null;
    }
  }

  /**
   * Получить токен Microsoft Graph / будущего API без повторного ввода пароля.
   */
  async function acquireTokenSilent(scopes) {
    if (!isConfigured()) return null;
    try {
      const instance = getMsalInstance();
      const account = instance.getActiveAccount() || instance.getAllAccounts()[0];
      if (!account) return null;
      const result = await instance.acquireTokenSilent({
        scopes: scopes || getConfig().scopes,
        account
      });
      return result.accessToken;
    } catch (e) {
      return null;
    }
  }

  /**
   * Временный режим предпросмотра для проверки интерфейса до ввода Azure Client ID.
   */
  function enterDemoPreview(emailInput, nameInput) {
    const rawEmail = (emailInput || "231456@astanait.edu.kz").trim().toLowerCase();
    if (!validateUniversityEmail(rawEmail)) {
      throw new Error(`DOMAIN_MISMATCH:${rawEmail}`);
    }
    const displayName = (nameInput || "AITU Student").trim();
    const session = {
      mode: "preview",
      name: displayName,
      email: rawEmail,
      studentId: rawEmail.split("@")[0],
      department: "Astana IT University (Preview Mode)",
      initials: extractInitials(displayName, rawEmail),
      photoUrl: null,
      authenticatedAt: new Date().toISOString()
    };
    localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(session));
    return session;
  }

  function getActiveSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SESSION);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.email) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function clearSession() {
    localStorage.removeItem(STORAGE_KEYS.SESSION);
  }

  async function signOut() {
    const session = getActiveSession();
    clearSession();

    if (session && session.mode === "microsoft" && isConfigured() && typeof msal !== "undefined") {
      try {
        const instance = getMsalInstance();
        const account = instance.getActiveAccount() || instance.getAllAccounts()[0];
        if (account) {
          await instance.logoutRedirect({
            account,
            postLogoutRedirectUri: window.location.origin + "/"
          });
          return;
        }
      } catch (e) {
        console.warn("MSAL logout fallback:", e);
      }
    }

    window.location.href = "index.html";
  }

  /**
   * Заготовка для следующего шага: получение предметов и текущих баллов по API.
   */
  async function fetchStudentGradesApiStub() {
    const session = getActiveSession();
    return {
      connected: false,
      provider: "AITU DU / Moodle API",
      studentEmail: session ? session.email : null,
      authMode: session ? session.mode : "none",
      message: "Авторизация Microsoft активна. Интеграция API предметов и текущих баллов подключается следующим этапом."
    };
  }

  return {
    getConfig,
    saveRuntimeConfig,
    isConfigured,
    validateUniversityEmail,
    handleRedirectResponse,
    signInWithMicrosoft,
    acquireTokenSilent,
    enterDemoPreview,
    getActiveSession,
    clearSession,
    signOut,
    fetchStudentGradesApiStub
  };
})();
