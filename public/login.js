/**
 * Page 1 Controller — AITU GRADES (Microsoft Entra ID Login)
 */

(function () {
  function setMessage(html, type) {
    const msgBox = document.getElementById("auth-message-box");
    if (!msgBox) return;

    if (!html) {
      msgBox.classList.add("hidden");
      return;
    }

    msgBox.classList.remove("hidden");
    if (type === "error") {
      msgBox.className =
        "rounded-xl p-3.5 text-xs leading-relaxed border bg-[#F4D2FB]/55 border-[#E8A8F5] text-[#581C87]";
    } else if (type === "success") {
      msgBox.className =
        "rounded-xl p-3.5 text-xs leading-relaxed border bg-[#DDF3CF]/70 border-[#B7E29B] text-[#1A4D10]";
    } else {
      msgBox.className =
        "rounded-xl p-3.5 text-xs leading-relaxed border bg-[#DBEAFE]/70 border-[#BFDBFE] text-[#1E3A8A]";
    }
    msgBox.innerHTML = html;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function handleAuthError(err) {
    const raw = err && err.message ? err.message : String(err);

    if (raw.includes("user_cancelled")) {
      setMessage("Вход отменён пользователем.", "info");
      return;
    }

    if (raw.startsWith("DOMAIN_MISMATCH:")) {
      const badEmail = raw.replace("DOMAIN_MISMATCH:", "");
      setMessage(
        `<strong>Доступ ограничен:</strong> учётная запись <code class="font-mono-num font-semibold">${escapeHtml(badEmail)}</code> не относится к домену <code class="font-mono-num font-semibold">@astanait.edu.kz</code>.`,
        "error"
      );
      return;
    }

    setMessage(`<strong>Ошибка авторизации Microsoft:</strong> ${escapeHtml(raw)}`, "error");
  }

  async function triggerMicrosoftLogin() {
    try {
      setMessage("Переход на страницу входа Microsoft...", "info");
      const session = await window.AituAuth.signInWithMicrosoft(false);
      if (session) {
        setMessage(`Вход выполнен: <strong>${escapeHtml(session.name)}</strong>. Переходим в кабинет...`, "success");
        setTimeout(() => {
          window.location.href = "dashboard.html";
        }, 300);
      }
    } catch (err) {
      handleAuthError(err);
    }
  }

  async function initLoginPage() {
    // 1. Обработка возврата после Microsoft loginRedirect
    try {
      const redirectedSession = await window.AituAuth.handleRedirectResponse();
      if (redirectedSession) {
        setMessage(
          `Авторизация подтверждена: <strong>${escapeHtml(redirectedSession.name)}</strong>. Переход в кабинет...`,
          "success"
        );
        setTimeout(() => {
          window.location.href = "dashboard.html";
        }, 250);
        return;
      }
    } catch (err) {
      handleAuthError(err);
    }

    // 2. Если пользователь уже вошёл — сразу открываем 2-ю страницу
    const existing = window.AituAuth.getActiveSession();
    if (existing) {
      window.location.href = "dashboard.html";
      return;
    }

    // 3. Кнопка входа через Microsoft
    document.getElementById("ms-login-btn")?.addEventListener("click", triggerMicrosoftLogin);
  }

  document.addEventListener("DOMContentLoaded", initLoginPage);
})();
