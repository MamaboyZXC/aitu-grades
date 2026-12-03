/**
 * Page 2 Controller — AITU GRADES Academic Dashboard
 * Features:
 * - Automatic background sync via Chrome Extension (AITU Grades Auto-Sync)
 * - Exact Moodle Course Total display (fixed Moodle 4.x overview/user table parsing)
 * - 1, 2, 3 Semesters with persistent manual semester assignment per course
 * - Interactive 60/40 sliders & Target Grade solver
 */

const GRADING_SCALE = [
  { min: 95, letter: "A", gpa: 4.0, title: "Отлично", badge: "badge-green" },
  { min: 90, letter: "A-", gpa: 3.67, title: "Отлично", badge: "badge-green" },
  { min: 85, letter: "B+", gpa: 3.33, title: "Хорошо", badge: "badge-brand" },
  { min: 80, letter: "B", gpa: 3.0, title: "Хорошо", badge: "badge-brand" },
  { min: 75, letter: "B-", gpa: 2.67, title: "Хорошо", badge: "badge-brand" },
  { min: 70, letter: "C+", gpa: 2.33, title: "Удовл.", badge: "badge-purple" },
  { min: 65, letter: "C", gpa: 2.0, title: "Удовл.", badge: "badge-purple" },
  { min: 60, letter: "C-", gpa: 1.67, title: "Удовл.", badge: "badge-purple" },
  { min: 55, letter: "D+", gpa: 1.33, title: "Минимум", badge: "badge-pink" },
  { min: 50, letter: "D", gpa: 1.0, title: "Минимум", badge: "badge-pink" },
  { min: 0, letter: "F", gpa: 0.0, title: "Retake", badge: "badge-pink" }
];

const EMPTY_SEMESTERS = { "1": [], "2": [], "3": [] };

let state = {
  user: null,
  activeSemester: "1",
  semesters: { "1": [], "2": [], "3": [] },
  semesterOverrides: {}, // { moodleCourseId: "1" | "2" | "3" }
  metaOverrides: {},     // { moodleCourseId: { credits, includeInGpa } }
  activeCourseId: null,
  targetLetter: "A-",
  activeSyncTab: "extension",
  extensionReady: false,
  isSyncing: false
};

function getStorageKey(email) {
  return `aitu_grades_semesters_v2_${(email || "default").toLowerCase()}`;
}

function getOverrideKey(email) {
  return `aitu_grades_sem_overrides_${(email || "default").toLowerCase()}`;
}

function getMetaOverrideKey(email) {
  return `aitu_grades_meta_overrides_${(email || "default").toLowerCase()}`;
}

function normalizeCourseData(course) {
  if (!course || !course.syncedFromMoodle) return course;

  const hasOverview = course.moodleOverviewGrade !== undefined && course.moodleOverviewGrade !== null;
  if (!hasOverview) return course;

  const ov = Math.round(Number(course.moodleOverviewGrade) * 10) / 10;
  const hasDetailFlags = Boolean(course.hasRealRk1 || course.hasRealRk2 || course.hasRealFinal);
  const sim = calculateCourseGrade(course.rk1, course.rk2, course.final);

  // Auto-heal courses where legacy parser read raw /30 points (e.g. 25.9 instead of 86.3%)
  // or where Moodle already posted a final Course total without separate RK/Final breakdown
  const looksCorrupted =
    !course.userModified &&
    ((!hasDetailFlags) || (ov >= 50 && Math.abs(sim.totalScore - ov) > 12));

  if (looksCorrupted) {
    course.rk1 = ov;
    course.rk2 = ov;
    course.final = ov;
    course.isFinalized = true;
  } else if (course.hasRealRk1 && course.hasRealRk2 && course.hasRealFinal) {
    course.isFinalized = true;
  }

  return course;
}

function getCourseLocks(course) {
  if (!course || !course.syncedFromMoodle) {
    return { rk1: false, rk2: false, final: false, all: false };
  }
  const finalized = Boolean(course.isFinalized || (course.hasRealRk1 && course.hasRealRk2 && course.hasRealFinal));
  const rk1 = finalized || Boolean(course.hasRealRk1);
  const rk2 = finalized || Boolean(course.hasRealRk2);
  const finalLocked = finalized || Boolean(course.hasRealFinal);
  return {
    rk1,
    rk2,
    final: finalLocked,
    all: rk1 && rk2 && finalLocked
  };
}

function loadSemesters() {
  const key = getStorageKey(state.user?.email);
  const raw = localStorage.getItem(key);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      state.semesters = {
        "1": Array.isArray(parsed["1"]) ? parsed["1"].map(normalizeCourseData) : [],
        "2": Array.isArray(parsed["2"]) ? parsed["2"].map(normalizeCourseData) : [],
        "3": Array.isArray(parsed["3"]) ? parsed["3"].map(normalizeCourseData) : []
      };
    } catch (e) {
      state.semesters = JSON.parse(JSON.stringify(EMPTY_SEMESTERS));
    }
  } else {
    state.semesters = JSON.parse(JSON.stringify(EMPTY_SEMESTERS));
  }

  try {
    state.semesterOverrides = JSON.parse(localStorage.getItem(getOverrideKey(state.user?.email)) || "{}");
  } catch (e) {
    state.semesterOverrides = {};
  }

  try {
    state.metaOverrides = JSON.parse(localStorage.getItem(getMetaOverrideKey(state.user?.email)) || "{}");
  } catch (e) {
    state.metaOverrides = {};
  }

  syncActiveCourseForSemester();
  saveSemesters();
}

function saveSemesters() {
  localStorage.setItem(getStorageKey(state.user?.email), JSON.stringify(state.semesters));
  localStorage.setItem(getOverrideKey(state.user?.email), JSON.stringify(state.semesterOverrides));
  localStorage.setItem(getMetaOverrideKey(state.user?.email), JSON.stringify(state.metaOverrides));
}

function getActiveSemesterCourses() {
  return state.semesters[state.activeSemester] || [];
}

function syncActiveCourseForSemester() {
  const list = getActiveSemesterCourses();
  if (list.length === 0) {
    state.activeCourseId = null;
  } else if (!list.some((c) => c.id === state.activeCourseId)) {
    state.activeCourseId = list[0].id;
  }
}

function getActiveCourse() {
  const list = getActiveSemesterCourses();
  return list.find((c) => c.id === state.activeCourseId) || list[0] || null;
}

function lookupScaleByScore(score) {
  // Стандартное округление до целого балла по правилам РК / AITU (напр., 89.5 -> 90 -> A-)
  const rounded = Math.round(Number(score) || 0);
  return GRADING_SCALE.find((g) => rounded >= g.min) || GRADING_SCALE[GRADING_SCALE.length - 1];
}

function calculateCourseGrade(rk1, rk2, finalExam) {
  const rk1Val = Math.min(100, Math.max(0, parseFloat(rk1) || 0));
  const rk2Val = Math.min(100, Math.max(0, parseFloat(rk2) || 0));
  const finalVal = Math.min(100, Math.max(0, parseFloat(finalExam) || 0));

  const admissionRating = Math.round(((rk1Val + rk2Val) / 2) * 10) / 10;
  const isAdmitted = admissionRating >= 50;

  const semesterPoints = Math.round((rk1Val * 0.3 + rk2Val * 0.3) * 10) / 10;
  const finalPoints = Math.round(finalVal * 0.4 * 10) / 10;
  const totalScore = Math.round((semesterPoints + finalPoints) * 10) / 10;

  const isFinalPassed = finalVal >= 50;
  const isPassed = isAdmitted && isFinalPassed && Math.round(totalScore) >= 50;

  const gradeInfo = lookupScaleByScore(totalScore);

  let effectiveLetter = gradeInfo.letter;
  let effectiveGpa = gradeInfo.gpa;
  let effectiveTitle = gradeInfo.title;
  let effectiveBadge = gradeInfo.badge;

  if (!isAdmitted) {
    effectiveLetter = "F";
    effectiveGpa = 0.0;
    effectiveTitle = "Недопуск";
    effectiveBadge = "badge-pink";
  } else if (!isFinalPassed) {
    effectiveLetter = "F";
    effectiveGpa = 0.0;
    effectiveTitle = "Экзамен < 50";
    effectiveBadge = "badge-pink";
  }

  return {
    rk1: rk1Val,
    rk2: rk2Val,
    final: finalVal,
    admissionRating,
    isAdmitted,
    semesterPoints,
    finalPoints,
    totalScore,
    isFinalPassed,
    isPassed,
    letter: effectiveLetter,
    gpa: effectiveGpa,
    title: effectiveTitle,
    badge: effectiveBadge
  };
}

function getGradeBadgeForScore(score) {
  return lookupScaleByScore(score);
}

/**
 * Единый источник истины для оценки и GPA предмета:
 * - Если студент не трогал ползунки и в Moodle есть точный Course total (при неполных РК/Final),
 *   берём GPA ровно от отображаемого балла Moodle, чтобы список предметов и GPA совпадали на 100%.
 * - Как только студент двигает ползунки (userModified) или предмет добавлен вручную,
 *   GPA считается строго по формуле 60/40 с учётом порогов допуска и экзамена.
 */
function getEffectiveCourseGrade(course) {
  const sim = calculateCourseGrade(course.rk1, course.rk2, course.final);
  const hasOverview = course.moodleOverviewGrade !== undefined && course.moodleOverviewGrade !== null;
  const hasAllMoodleParts = Boolean(course.hasRealRk1 && course.hasRealRk2 && course.hasRealFinal);

  if (hasOverview && !course.userModified && !hasAllMoodleParts) {
    const ovScore = Math.round(Number(course.moodleOverviewGrade) * 10) / 10;
    const scale = lookupScaleByScore(ovScore);
    return {
      score: ovScore,
      letter: scale.letter,
      gpa: scale.gpa,
      badge: scale.badge,
      title: scale.title,
      source: "moodle"
    };
  }

  return {
    score: sim.totalScore,
    letter: sim.letter,
    gpa: sim.gpa,
    badge: sim.badge,
    title: sim.title,
    source: "formula"
  };
}

function isCourseIncludedInGpa(course) {
  if (course.includeInGpa === false) return false;
  const credits = parseFloat(course.credits);
  if (Number.isNaN(credits) || credits <= 0) return false;
  return true;
}

function computeGpaForList(courses) {
  let quality = 0;
  let credits = 0;
  courses.forEach((c) => {
    if (!isCourseIncludedInGpa(c)) return;
    const eff = getEffectiveCourseGrade(c);
    const cr = parseFloat(c.credits) || 0;
    quality += eff.gpa * cr;
    credits += cr;
  });
  return {
    gpa: credits > 0 ? (quality / credits).toFixed(2) : "0.00",
    totalCredits: credits
  };
}

function calculateRequiredFinal(targetLetter, rk1, rk2) {
  const targetObj = GRADING_SCALE.find((g) => g.letter === targetLetter);
  if (!targetObj) return null;

  const admissionRating = (rk1 + rk2) / 2;
  const isAdmitted = admissionRating >= 50;
  const currentSem = rk1 * 0.3 + rk2 * 0.3;
  const maxPossibleTotal = Math.round((currentSem + 40) * 10) / 10;
  const maxGrade = lookupScaleByScore(maxPossibleTotal);

  if (!isAdmitted) {
    return {
      status: "not_admitted",
      requiredScore: null,
      message: "При текущих РК1 и РК2 рейтинг допуска меньше 50 — допуск к экзамену отсутствует."
    };
  }

  const rawNeeded = (targetObj.min - currentSem) / 0.4;
  const requiredScore = Math.ceil(rawNeeded);

  if (requiredScore > 100) {
    return {
      status: "unreachable",
      requiredScore: null,
      message: `Оценка ${targetLetter} недостижима при текущих баллах РК. Максимально возможный итог при 100 на экзамене: ${maxPossibleTotal} (${maxGrade.letter}).`
    };
  }

  if (requiredScore <= 50) {
    return {
      status: "guaranteed",
      requiredScore: 50,
      message: `Для оценки ${targetLetter} достаточно набрать минимальный проходной порог экзамена:`
    };
  }

  return {
    status: "possible",
    requiredScore,
    message: `Чтобы получить ${targetLetter}, на финальном экзамене необходимо набрать минимум:`
  };
}

function showSyncBanner(html, tone = "success", actionsHtml = "") {
  const banner = document.getElementById("sync-banner");
  const text = document.getElementById("sync-banner-text");
  const actions = document.getElementById("sync-banner-actions");
  if (!banner || !text) return;

  banner.classList.remove("hidden");
  if (tone === "error") {
    banner.className = "rounded-2xl px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3 border bg-[#F4D2FB]/60 border-[#E8A8F5] text-[#581C87]";
  } else if (tone === "info") {
    banner.className = "rounded-2xl px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3 border bg-[#DBEAFE]/70 border-[#BFDBFE] text-[#1E3A8A]";
  } else {
    banner.className = "rounded-2xl px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-3 border bg-[#DDF3CF]/75 border-[#B7E29B] text-[#1A4D10]";
  }
  text.innerHTML = html;
  if (actions) actions.innerHTML = actionsHtml;
}

function renderExtensionStatus() {
  const dot = document.getElementById("ext-status-dot");
  const text = document.getElementById("ext-status-text");
  const btnLabel = document.getElementById("sync-btn-label");
  const icon = document.getElementById("sync-btn-icon");

  if (state.extensionReady) {
    if (dot) dot.className = "w-1.5 h-1.5 rounded-full bg-[#16A34A]";
    if (text) text.textContent = "Moodle Auto-Sync активен";
    if (btnLabel) btnLabel.textContent = state.isSyncing ? "Синхронизация..." : "Обновить оценки";
  } else {
    if (dot) dot.className = "w-1.5 h-1.5 rounded-full bg-[#A1A1AA]";
    if (text) text.textContent = "Расширение не установлено";
    if (btnLabel) btnLabel.textContent = "Подключить Moodle";
  }

  if (icon) {
    icon.classList.toggle("animate-spin", state.isSyncing);
  }
}

function renderUserIdentity() {
  const u = state.user;
  if (!u) return;

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setText("header-user-name", u.name);
  setText("header-user-email", u.email);

  const avatarEl = document.getElementById("user-avatar");
  if (avatarEl) {
    if (u.photoUrl) {
      avatarEl.innerHTML = `<img src="${u.photoUrl}" alt="Avatar" class="w-full h-full object-cover">`;
    } else {
      avatarEl.textContent = u.initials || "AS";
    }
  }
}

function renderSemesterTabs() {
  ["1", "2", "3"].forEach((sem) => {
    const countEl = document.getElementById(`sem-count-${sem}`);
    if (countEl) countEl.textContent = state.semesters[sem].length;
  });

  document.querySelectorAll(".semester-tab").forEach((btn) => {
    const sem = btn.getAttribute("data-semester");
    if (sem === state.activeSemester) {
      btn.className = "semester-tab px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer bg-[#1D4ED8] text-white";
    } else {
      btn.className = "semester-tab px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer text-[#52525C] hover:bg-[#F4F4F5] hover:text-[#020617]";
    }
  });

  const titleEl = document.getElementById("sidebar-semester-title");
  if (titleEl) titleEl.textContent = `${state.activeSemester} семестр — Дисциплины`;

  const emptyHead = document.getElementById("empty-semester-heading");
  if (emptyHead) emptyHead.textContent = `В ${state.activeSemester} семестре пока нет предметов`;
}

function renderCourseList() {
  const container = document.getElementById("courses-list-container");
  if (!container) return;

  const courses = getActiveSemesterCourses();

  if (courses.length === 0) {
    container.innerHTML = `
      <div class="py-6 text-center text-xs text-[#52525C]">
        Нет дисциплин в ${state.activeSemester} семестре.
      </div>
    `;
    return;
  }

  container.innerHTML = courses
    .map((course) => {
      const isActive = course.id === state.activeCourseId;
      const eff = getEffectiveCourseGrade(course);
      const excluded = !isCourseIncludedInGpa(course);

      return `
        <div data-id="${course.id}" class="course-item group ${isActive ? "active" : ""} ${excluded ? "opacity-55" : ""}">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <span class="font-mono-num text-[11px] font-semibold text-[#1D4ED8] truncate max-w-[110px]">${escapeHtml(course.code || "AITU")}</span>
              <span class="text-[11px] text-[#52525C]">• ${course.credits} ECTS${excluded ? " • вне GPA" : ""}</span>
            </div>
            <div class="text-xs font-medium text-[#020617] truncate mt-0.5">${escapeHtml(course.name)}</div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <div class="text-right font-mono-num">
              <div class="text-xs font-semibold text-[#020617]" title="${eff.source === "moodle" ? "Текущий балл в Moodle (Overview)" : "Расчёт 60/40"}">${eff.score.toFixed(1)}</div>
            </div>
            <span class="inline-flex items-center justify-center min-w-[30px] h-7 px-1.5 rounded-lg text-xs font-mono-num font-semibold ${eff.badge}">
              ${eff.letter}
            </span>
            <button data-delete-id="${course.id}" class="delete-course-btn opacity-0 group-hover:opacity-100 text-[#52525C] hover:text-[#701A75] text-xs bg-transparent border-0 cursor-pointer px-1 transition" title="Удалить">✕</button>
          </div>
        </div>
      `;
    })
    .join("");

  container.querySelectorAll(".course-item").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest(".delete-course-btn")) return;
      state.activeCourseId = el.getAttribute("data-id");
      renderAll();
    });
  });

  container.querySelectorAll(".delete-course-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.getAttribute("data-delete-id");
      state.semesters[state.activeSemester] = state.semesters[state.activeSemester].filter((c) => c.id !== id);
      syncActiveCourseForSemester();
      saveSemesters();
      renderAll();
    });
  });
}

function updateSliderVisual(sliderId, inputId, field, value, isLocked) {
  const slider = document.getElementById(sliderId);
  const input = document.getElementById(inputId);
  if (slider) {
    if (document.activeElement !== slider) slider.value = value;
    slider.disabled = Boolean(isLocked);
    const fill = isLocked ? "#9CA3AF" : "#2C7FFF";
    slider.style.background = `linear-gradient(to right, ${fill} 0%, ${fill} ${value}%, #E4E4E7 ${value}%, #E4E4E7 100%)`;
  }
  if (input) {
    if (document.activeElement !== input) input.value = value;
    input.disabled = Boolean(isLocked);
  }
  document.querySelectorAll(`[data-field="${field}"][data-quick-score]`).forEach((btn) => {
    btn.disabled = Boolean(isLocked);
    btn.classList.toggle("opacity-40", Boolean(isLocked));
    btn.classList.toggle("cursor-not-allowed", Boolean(isLocked));
  });
}

function renderActiveCourse() {
  const course = getActiveCourse();
  const emptyCard = document.getElementById("empty-semester-card");
  const simStack = document.getElementById("simulator-stack");

  if (!course) {
    emptyCard?.classList.remove("hidden");
    simStack?.classList.add("hidden");
    return;
  }

  emptyCard?.classList.add("hidden");
  simStack?.classList.remove("hidden");

  const g = calculateCourseGrade(course.rk1, course.rk2, course.final);
  const eff = getEffectiveCourseGrade(course);
  const locks = getCourseLocks(course);

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setText("active-course-code", course.code || "AITU");
  setText("active-course-name", course.name);

  const creditsInput = document.getElementById("active-course-credits-input");
  if (creditsInput && document.activeElement !== creditsInput) {
    creditsInput.value = course.credits;
  }

  const includeCb = document.getElementById("active-course-include-gpa");
  if (includeCb) {
    includeCb.checked = course.includeInGpa !== false;
  }

  const moveSel = document.getElementById("move-course-semester-select");
  if (moveSel) moveSel.value = state.activeSemester;

  const ovPill = document.getElementById("moodle-overview-pill");
  const ovVal = document.getElementById("moodle-overview-value");
  if (ovPill && ovVal) {
    if (course.moodleOverviewGrade !== undefined && course.moodleOverviewGrade !== null) {
      ovPill.classList.remove("hidden");
      ovVal.textContent = `${Number(course.moodleOverviewGrade).toFixed(2)}`;
    } else {
      ovPill.classList.add("hidden");
    }
  }

  // Lock badges on sliders
  const setLockTag = (id, locked) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle("hidden", !locked);
    if (locked) el.textContent = "🔒 Зафиксировано";
  };
  setLockTag("rk1-source-tag", locks.rk1);
  setLockTag("rk2-source-tag", locks.rk2);
  setLockTag("final-source-tag", locks.final);

  document.getElementById("course-locked-pill")?.classList.toggle("hidden", !locks.all);
  const slidersSub = document.getElementById("sliders-subtitle");
  if (slidersSub) {
    if (locks.all) {
      slidersSub.textContent = "Итоговая оценка уже выставлена в Moodle — ползунки заблокированы";
    } else if (locks.rk1 || locks.rk2 || locks.final) {
      slidersSub.textContent = "Выставленные в Moodle оценки зафиксированы; можно двигать только оставшиеся ползунки";
    } else {
      slidersSub.textContent = "Изменяйте баллы за рубежный контроль и экзамен для мгновенного пересчёта";
    }
  }

  // Always show unified effective score/letter/GPA matching left sidebar & Semester GPA!
  setText("summary-total-score", eff.score.toFixed(1));
  setText("summary-letter", eff.letter);
  setText("summary-title", eff.title);
  setText("summary-gpa", eff.gpa.toFixed(2));
  setText("breakdown-sem", g.semesterPoints.toFixed(1));
  setText("breakdown-exam", g.finalPoints.toFixed(1));

  const gradeTile = document.getElementById("summary-grade-tile");
  if (gradeTile) {
    gradeTile.className = `rounded-[14px] p-3.5 border border-transparent ${eff.badge}`;
  }

  const isEffectivePassed = eff.letter !== "F";

  const admBadge = document.getElementById("badge-admission");
  if (admBadge) {
    if (locks.all && isEffectivePassed) {
      admBadge.textContent = "Курс завершён";
      admBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-green";
    } else if (g.isAdmitted) {
      admBadge.textContent = `Допущен (${g.admissionRating})`;
      admBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-green";
    } else {
      admBadge.textContent = `Недопуск (${g.admissionRating} < 50)`;
      admBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-pink";
    }
  }

  const examBadge = document.getElementById("badge-exam");
  if (examBadge) {
    if (locks.all && isEffectivePassed) {
      examBadge.textContent = `Итог: ${eff.letter} (${eff.score.toFixed(1)})`;
      examBadge.className = `px-2.5 py-1 rounded-full text-xs font-medium ${eff.badge}`;
    } else if (g.isFinalPassed) {
      examBadge.textContent = `Экзамен сдан (${g.final})`;
      examBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-green";
    } else {
      examBadge.textContent = `Экзамен < 50 (${g.final})`;
      examBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-pink";
    }
  }

  const bar = document.getElementById("score-progress-bar");
  if (bar) {
    bar.style.width = `${Math.min(100, eff.score)}%`;
    bar.style.backgroundColor = !isEffectivePassed ? "#A21CAF" : eff.score >= 90 ? "#15803D" : "#1D4ED8";
  }

  updateSliderVisual("slider-rk1", "input-rk1", "rk1", course.rk1, locks.rk1);
  updateSliderVisual("slider-rk2", "input-rk2", "rk2", course.rk2, locks.rk2);
  updateSliderVisual("slider-final", "input-final", "final", course.final, locks.final);
}

function renderTargetSolver() {
  const course = getActiveCourse();
  if (!course) return;

  const locks = getCourseLocks(course);
  const btnBox = document.getElementById("target-grade-buttons");
  const resultBox = document.getElementById("target-result-container");

  if (locks.final) {
    if (btnBox) btnBox.innerHTML = "";
    if (resultBox) {
      const eff = getEffectiveCourseGrade(course);
      resultBox.innerHTML = `
        <div class="rounded-xl p-4 bg-[#F4F4F5] border border-[#E4E4E7] text-xs text-[#52525C] leading-relaxed">
          <strong class="text-[#020617]">Оценка уже выставлена в Moodle (${eff.score.toFixed(1)} • ${eff.letter}).</strong>
          Изменить итоговый балл по этому предмету уже нельзя, поэтому целевой калькулятор отключён.
        </div>
      `;
    }
    return;
  }

  if (btnBox) {
    btnBox.innerHTML = ["A", "A-", "B+", "B", "B-", "C+", "C", "D"]
      .map((letter) => {
        const active = state.targetLetter === letter;
        return `
          <button data-letter="${letter}" class="target-btn font-mono-num text-xs px-3.5 py-1.5 ${
            active ? "btn-brand !rounded-lg !shadow-none" : "btn-secondary"
          }">${letter}</button>
        `;
      })
      .join("");

    btnBox.querySelectorAll(".target-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.targetLetter = btn.getAttribute("data-letter");
        renderTargetSolver();
      });
    });
  }

  const res = calculateRequiredFinal(state.targetLetter, course.rk1, course.rk2);
  if (!resultBox || !res) return;

  if (res.status === "not_admitted" || res.status === "unreachable") {
    resultBox.innerHTML = `
      <div class="rounded-xl p-4 badge-pink text-xs leading-relaxed">
        <div class="font-semibold mb-0.5">${res.status === "not_admitted" ? "Недопуск к экзамену" : "Цель недостижима"}</div>
        <div>${res.message}</div>
      </div>
    `;
  } else {
    const toneClass = res.status === "guaranteed" ? "badge-green" : "badge-brand";
    resultBox.innerHTML = `
      <div class="rounded-xl p-4 ${toneClass} flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div class="text-xs leading-relaxed">
          <div>${res.message}</div>
          <div class="mt-1 flex items-baseline gap-1.5">
            <span class="font-mono-num text-2xl font-bold">${res.requiredScore}</span>
            <span class="opacity-80">баллов из 100 на финальном экзамене</span>
          </div>
        </div>
        <button id="apply-target-btn" class="btn-brand px-3.5 py-2 text-xs !shadow-none shrink-0">
          Установить на ползунке
        </button>
      </div>
    `;

    document.getElementById("apply-target-btn")?.addEventListener("click", () => {
      if (getCourseLocks(course).final) return;
      course.final = res.requiredScore;
      course.userModified = true;
      saveSemesters();
      renderAll();
    });
  }
}

function renderGpaMetrics() {
  const semStats = computeGpaForList(getActiveSemesterCourses());
  const allCourses = [...state.semesters["1"], ...state.semesters["2"], ...state.semesters["3"]];
  const allStats = computeGpaForList(allCourses);

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setText("sidebar-semester-gpa", semStats.gpa);
  setText("sidebar-credits", `(${semStats.totalCredits} ECTS)`);
  setText("header-cgpa", allStats.gpa);
  setText("header-total-credits", `${allStats.totalCredits} ECTS`);
}

function renderAll() {
  renderExtensionStatus();
  renderSemesterTabs();
  renderCourseList();
  renderActiveCourse();
  renderTargetSolver();
  renderGpaMetrics();
}

// =========================================================================
// CHROME EXTENSION AUTO-SYNC BRIDGE
// =========================================================================

function triggerExtensionSync() {
  if (!state.extensionReady) {
    openSyncModal();
    return;
  }
  if (state.isSyncing) return;

  state.isSyncing = true;
  renderExtensionStatus();
  showSyncBanner("Синхронизация с lms.astanait.edu.kz...", "info");
  window.postMessage({ type: "AITU_SYNC_REQUEST" }, "*");
}

function applySyncedSemesters(incomingSemesters) {
  const merged = { "1": [], "2": [], "3": [] };
  let total = 0;

  ["1", "2", "3"].forEach((sem) => {
    const arr = Array.isArray(incomingSemesters[sem]) ? incomingSemesters[sem] : [];
    arr.forEach((course) => {
      const cid = course.moodleCourseId;
      const targetSem = (cid && state.semesterOverrides[cid]) || sem;
      const meta = (cid && state.metaOverrides[cid]) || null;

      // Auto-exclude completely ungraded Moodle courses (no overview, no RK, no Final) from GPA
      const isUngraded =
        (course.moodleOverviewGrade === null || course.moodleOverviewGrade === undefined) &&
        !course.hasRealRk1 &&
        !course.hasRealRk2 &&
        !course.hasRealFinal;

      const hydrated = {
        ...course,
        credits: meta && meta.credits !== undefined ? meta.credits : course.credits,
        includeInGpa:
          meta && meta.includeInGpa !== undefined
            ? meta.includeInGpa
            : course.includeInGpa !== undefined
            ? course.includeInGpa
            : !isUngraded
      };

      merged[targetSem].push(normalizeCourseData(hydrated));
      total++;
    });
  });

  state.semesters = merged;

  // Keep user's current semester if it has courses, else switch to first non-empty
  if (state.semesters[state.activeSemester].length === 0) {
    const firstNonEmpty = ["1", "2", "3"].find((s) => state.semesters[s].length > 0);
    if (firstNonEmpty) state.activeSemester = firstNonEmpty;
  }

  syncActiveCourseForSemester();
  saveSemesters();
  renderAll();

  showSyncBanner(
    `<strong>Оценки обновлены из Moodle:</strong> загружено <strong>${total}</strong> дисциплин с <code class="font-mono-num">lms.astanait.edu.kz</code>.`,
    "success"
  );
}

function setupExtensionListener() {
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data) return;

    if (event.data.type === "AITU_EXT_READY") {
      const wasReady = state.extensionReady;
      state.extensionReady = true;
      renderExtensionStatus();
      document.getElementById("moodle-sync-modal")?.classList.add("hidden");

      // Automatically sync grades right when the user opens the dashboard!
      if (!wasReady) {
        triggerExtensionSync();
      }
      return;
    }

    if (event.data.type === "AITU_SYNC_PROGRESS") {
      showSyncBanner(escapeHtml(event.data.message || "Загрузка..."), "info");
      return;
    }

    if (event.data.type === "AITU_SYNC_RESULT") {
      state.isSyncing = false;
      renderExtensionStatus();

      if (event.data.ok && event.data.semesters) {
        applySyncedSemesters(event.data.semesters);
      } else if (event.data.code === "MOODLE_LOGIN_REQUIRED") {
        showSyncBanner(
          "Чтобы подтянуть оценки, сначала войди в <strong>lms.astanait.edu.kz</strong> в этом браузере, затем нажми «Обновить оценки».",
          "info",
          `<a href="https://lms.astanait.edu.kz/login/index.php" target="_blank" rel="noopener noreferrer" class="btn-brand px-3 py-1 text-[11px] no-underline !shadow-none">Открыть Moodle ↗</a>`
        );
      } else {
        showSyncBanner(
          `<strong>Не удалось синхронизировать:</strong> ${escapeHtml(event.data.error || "Ошибка сети")}`,
          "error"
        );
      }
    }
  });

  // Check if content.js already injected before dashboard.js ran
  if (document.documentElement.dataset.aituExtVersion) {
    state.extensionReady = true;
    renderExtensionStatus();
    triggerExtensionSync();
  } else {
    window.postMessage({ type: "AITU_EXT_PING" }, "*");
  }
}

// =========================================================================
// FALLBACK TABLE PASTE & MODAL CONTROLS
// =========================================================================

function handleMoodleTablePaste() {
  const raw = document.getElementById("moodle-paste-textarea")?.value.trim();
  const targetSem = document.getElementById("paste-target-semester")?.value || state.activeSemester;
  if (!raw) return;

  const lines = raw.split("\n");
  const imported = [];

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.length < 3) return;
    if (/^(course name|название курса|grade|оценка)/i.test(trimmed)) return;

    const parts = trimmed.split("\t").map((p) => p.trim()).filter(Boolean);
    let cleanName = "";
    let ov = null;

    if (parts.length >= 2) {
      cleanName = parts[0];
      const m = parts[1].replace(",", ".").match(/-?\d+(?:\.\d+)?/);
      if (m) ov = Math.round(Math.min(100, Math.max(0, parseFloat(m[0]))) * 100) / 100;
    } else {
      const m = trimmed.match(/(\d+(?:[.,]\d+)?)\s*%?$/);
      if (m) ov = Math.round(Math.min(100, Math.max(0, parseFloat(m[1].replace(",", ".")))) * 100) / 100;
      cleanName = trimmed.replace(/(\d+(?:[.,]\d+)?)\s*%?$/, "").replace(/[-–—]+$/, "").trim();
    }

    if (!cleanName || cleanName.length < 2) return;
    const base = ov !== null ? ov : 0;

    imported.push({
      id: `paste_${Date.now()}_${idx}`,
      name: cleanName,
      code: `AITU-${idx + 1}`,
      credits: 5,
      rk1: base,
      rk2: base,
      final: base,
      moodleOverviewGrade: ov,
      syncedFromMoodle: true
    });
  });

  if (imported.length === 0) {
    alert("Не удалось распознать предметы.");
    return;
  }

  state.semesters[targetSem] = imported;
  state.activeSemester = targetSem;
  syncActiveCourseForSemester();
  saveSemesters();
  document.getElementById("moodle-sync-modal")?.classList.add("hidden");
  renderAll();
  showSyncBanner(`Импортировано <strong>${imported.length}</strong> предметов в <strong>${targetSem} семестр</strong>.`, "success");
}

function renderSyncModalTabs() {
  document.querySelectorAll(".sync-tab-btn").forEach((btn) => {
    const tab = btn.getAttribute("data-sync-tab");
    if (tab === state.activeSyncTab) {
      btn.className = "sync-tab-btn py-2 px-2 rounded-lg text-xs font-semibold cursor-pointer transition bg-white text-[#020617] shadow-xs";
    } else {
      btn.className = "sync-tab-btn py-2 px-2 rounded-lg text-xs font-semibold cursor-pointer transition text-[#52525C] hover:text-[#020617]";
    }
  });

  ["extension", "paste"].forEach((t) => {
    document.getElementById(`sync-panel-${t}`)?.classList.toggle("hidden", t !== state.activeSyncTab);
  });
}

function openSyncModal() {
  const pasteSelect = document.getElementById("paste-target-semester");
  if (pasteSelect) pasteSelect.value = state.activeSemester;
  renderSyncModalTabs();
  document.getElementById("moodle-sync-modal")?.classList.remove("hidden");
}

// =========================================================================
// EVENTS & INIT
// =========================================================================

function setupSlider(sliderId, inputId, field) {
  const slider = document.getElementById(sliderId);
  const input = document.getElementById(inputId);

  slider?.addEventListener("input", (e) => {
    const course = getActiveCourse();
    if (!course || getCourseLocks(course)[field]) return;
    course[field] = parseFloat(e.target.value) || 0;
    course.userModified = true;
    if (input) input.value = course[field];
    saveSemesters();
    renderAll();
  });

  input?.addEventListener("change", (e) => {
    const course = getActiveCourse();
    if (!course || getCourseLocks(course)[field]) return;
    const val = Math.min(100, Math.max(0, parseFloat(e.target.value) || 0));
    e.target.value = val;
    course[field] = val;
    course.userModified = true;
    if (slider) slider.value = val;
    saveSemesters();
    renderAll();
  });
}

function setupEvents() {
  // 1 / 2 / 3 Semester Tabs
  document.querySelectorAll(".semester-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeSemester = btn.getAttribute("data-semester");
      syncActiveCourseForSemester();
      renderAll();
    });
  });

  // Move active course to another semester (saved across future Moodle syncs!)
  document.getElementById("move-course-semester-select")?.addEventListener("change", (e) => {
    const newSem = e.target.value;
    const course = getActiveCourse();
    if (!course || newSem === state.activeSemester) return;

    state.semesters[state.activeSemester] = state.semesters[state.activeSemester].filter((c) => c.id !== course.id);
    state.semesters[newSem].push(course);
    if (course.moodleCourseId) {
      state.semesterOverrides[course.moodleCourseId] = newSem;
    }
    state.activeSemester = newSem;
    state.activeCourseId = course.id;
    saveSemesters();
    renderAll();
  });

  // Edit ECTS credits for active course
  document.getElementById("active-course-credits-input")?.addEventListener("change", (e) => {
    const course = getActiveCourse();
    if (!course) return;
    const credits = Math.min(15, Math.max(0, parseInt(e.target.value, 10) || 0));
    e.target.value = credits;
    course.credits = credits;
    if (course.moodleCourseId) {
      state.metaOverrides[course.moodleCourseId] = {
        ...(state.metaOverrides[course.moodleCourseId] || {}),
        credits
      };
    }
    saveSemesters();
    renderAll();
  });

  // Toggle "Include in GPA" for active course
  document.getElementById("active-course-include-gpa")?.addEventListener("change", (e) => {
    const course = getActiveCourse();
    if (!course) return;
    course.includeInGpa = Boolean(e.target.checked);
    if (course.moodleCourseId) {
      state.metaOverrides[course.moodleCourseId] = {
        ...(state.metaOverrides[course.moodleCourseId] || {}),
        includeInGpa: course.includeInGpa
      };
    }
    saveSemesters();
    renderAll();
  });

  setupSlider("slider-rk1", "input-rk1", "rk1");
  setupSlider("slider-rk2", "input-rk2", "rk2");
  setupSlider("slider-final", "input-final", "final");

  document.querySelectorAll("[data-quick-score]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const course = getActiveCourse();
      const field = btn.getAttribute("data-field");
      const val = parseInt(btn.getAttribute("data-quick-score"), 10);
      if (course && field && !getCourseLocks(course)[field]) {
        course[field] = val;
        course.userModified = true;
        saveSemesters();
        renderAll();
      }
    });
  });

  document.getElementById("logout-btn")?.addEventListener("click", () => {
    window.AituAuth.signOut();
  });

  document.getElementById("close-sync-banner")?.addEventListener("click", () => {
    document.getElementById("sync-banner")?.classList.add("hidden");
  });

  // Header & Empty-state sync buttons
  document.getElementById("moodle-sync-action-btn")?.addEventListener("click", () => {
    if (state.extensionReady) triggerExtensionSync();
    else openSyncModal();
  });

  document.getElementById("empty-open-moodle-btn")?.addEventListener("click", () => {
    if (state.extensionReady) triggerExtensionSync();
    else openSyncModal();
  });

  document.getElementById("close-moodle-sync-modal")?.addEventListener("click", () => {
    document.getElementById("moodle-sync-modal")?.classList.add("hidden");
  });

  document.querySelectorAll(".sync-tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeSyncTab = btn.getAttribute("data-sync-tab");
      renderSyncModalTabs();
    });
  });

  document.getElementById("retry-ext-sync-btn")?.addEventListener("click", () => {
    if (document.documentElement.dataset.aituExtVersion) {
      state.extensionReady = true;
      document.getElementById("moodle-sync-modal")?.classList.add("hidden");
      triggerExtensionSync();
    } else {
      window.postMessage({ type: "AITU_EXT_PING" }, "*");
      setTimeout(() => {
        if (!state.extensionReady) {
          alert("Расширение ещё не обнаружено. После установки в chrome://extensions обновите эту страницу (⌘R).");
        }
      }, 400);
    }
  });

  document.getElementById("execute-moodle-paste-btn")?.addEventListener("click", handleMoodleTablePaste);

  // Add Course Modal
  const openAddCourse = () => {
    const semSel = document.getElementById("new-course-semester");
    if (semSel) semSel.value = state.activeSemester;
    document.getElementById("add-course-modal")?.classList.remove("hidden");
  };
  document.getElementById("open-add-course-btn")?.addEventListener("click", openAddCourse);
  document.getElementById("empty-add-course-btn")?.addEventListener("click", openAddCourse);
  document.getElementById("close-add-course-modal")?.addEventListener("click", () => {
    document.getElementById("add-course-modal")?.classList.add("hidden");
  });

  document.getElementById("save-new-course-btn")?.addEventListener("click", () => {
    const sem = document.getElementById("new-course-semester")?.value || state.activeSemester;
    const name = document.getElementById("new-course-name")?.value.trim();
    const code = document.getElementById("new-course-code")?.value.trim() || "AITU";
    const credits = parseInt(document.getElementById("new-course-credits")?.value, 10) || 5;
    if (!name) {
      alert("Введите название дисциплины");
      return;
    }
    const newCourse = { id: "c_" + Date.now(), name, code, credits, rk1: 80, rk2: 80, final: 80 };
    state.semesters[sem].push(newCourse);
    state.activeSemester = sem;
    state.activeCourseId = newCourse.id;
    saveSemesters();
    document.getElementById("new-course-name").value = "";
    document.getElementById("new-course-code").value = "";
    document.getElementById("add-course-modal")?.classList.add("hidden");
    renderAll();
  });

  // Clear current semester
  document.getElementById("clear-semester-btn")?.addEventListener("click", () => {
    if (state.semesters[state.activeSemester].length === 0) return;
    if (confirm(`Очистить все дисциплины в ${state.activeSemester} семестре?`)) {
      state.semesters[state.activeSemester] = [];
      syncActiveCourseForSemester();
      saveSemesters();
      renderAll();
    }
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function initDashboard() {
  const session = window.AituAuth.getActiveSession();
  if (!session) {
    window.location.href = "index.html";
    return;
  }

  state.user = session;
  renderUserIdentity();
  loadSemesters();
  setupEvents();
  renderAll();
  setupExtensionListener();
}

document.addEventListener("DOMContentLoaded", initDashboard);
