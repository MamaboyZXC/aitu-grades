/**
 * Page 2 Controller — AITU GRADES Academic Dashboard
 * Features:
 * - Dynamic Per-Assignment Sliders (auto-generated from Moodle gradebook OR local Syllabus PDF/DOCX/Text parser)
 * - Classic 60 / 40 mode toggle
 * - Automatic locking for already-graded Moodle items + manual weight/maxScore editor
 * - 1, 2, 3 Semesters, editable ECTS, "Include in GPA" toggle, and unified accurate GPA calculation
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

const CATEGORY_META = {
  rk1: { label: "РК 1", badge: "badge-brand" },
  rk2: { label: "РК 2", badge: "badge-purple" },
  final: { label: "Final", badge: "bg-[#1D4ED8] text-white" },
  general: { label: "Общее", badge: "bg-[#F4F4F5] text-[#52525C] border border-[#E4E4E7]" }
};

const EMPTY_SEMESTERS = { "1": [], "2": [], "3": [] };

let state = {
  user: null,
  activeSemester: "1",
  semesters: { "1": [], "2": [], "3": [] },
  semesterOverrides: {}, // { moodleCourseId: "1" | "2" | "3" }
  metaOverrides: {},     // { moodleCourseId: { credits, includeInGpa, gradingMode, customItems } }
  activeCourseId: null,
  targetLetter: "A-",
  activeSyncTab: "extension",
  editWeightsMode: false,
  syllabusDraftItems: [],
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

function lookupScaleByScore(score) {
  const rounded = Math.round(Number(score) || 0);
  return GRADING_SCALE.find((g) => rounded >= g.min) || GRADING_SCALE[GRADING_SCALE.length - 1];
}

// =========================================================================
// CORE GRADE CALCULATIONS (BOTH SIMPLE 60/40 & FLEXIBLE PER-ITEM MODE)
// =========================================================================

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
    semesterMax: 60,
    finalPoints,
    finalMax: 40,
    totalScore,
    isFinalPassed,
    isPassed,
    letter: effectiveLetter,
    gpa: effectiveGpa,
    title: effectiveTitle,
    badge: effectiveBadge
  };
}

function calculateItemsGrade(items) {
  // Always exclude FX/retake and Attendance from grade calculation
  const list = (Array.isArray(items) ? items : []).filter(
    (it) => it && !isFxOrRetakeName(it.name) && !isAttendanceName(it.name)
  );
  if (list.length === 0) {
    return {
      totalWeight: 0,
      totalScore: 0,
      semesterPoints: 0,
      semesterMax: 60,
      finalPoints: 0,
      finalMax: 40,
      admissionRating: 0,
      isAdmitted: true,
      hasRkItems: false,
      hasFinalItems: false,
      finalPct: 0,
      isFinalPassed: true,
      isPassed: false,
      letter: "F",
      gpa: 0.0,
      title: "Нет заданий",
      badge: "badge-pink"
    };
  }

  let totalWeight = 0;
  let rawEarned = 0;

  let rkWeight = 0;
  let rkEarned = 0;
  let finalWeight = 0;
  let finalEarned = 0;

  list.forEach((it) => {
    const w = Math.max(0, parseFloat(it.weight) || 0);
    const max = Math.max(0.01, parseFloat(it.maxScore) || 100);
    const score = Math.min(max, Math.max(0, parseFloat(it.score) || 0));
    const ratio = score / max;
    const earned = ratio * w;

    totalWeight += w;
    rawEarned += earned;

    if (it.category === "final") {
      finalWeight += w;
      finalEarned += earned;
    } else {
      rkWeight += w;
      rkEarned += earned;
    }
  });

  // If weights sum to > 0 and differ from 100, scale proportionally to 0..100
  const scale = totalWeight > 0 ? 100 / totalWeight : 0;
  const totalScore = Math.round(Math.min(100, rawEarned * scale) * 10) / 10;

  const hasRkItems = rkWeight > 0;
  const hasFinalItems = finalWeight > 0;

  const admissionRating = hasRkItems ? Math.round((rkEarned / rkWeight) * 100 * 10) / 10 : 100;
  const finalPct = hasFinalItems ? Math.round((finalEarned / finalWeight) * 100 * 10) / 10 : 100;

  const isAdmitted = !hasRkItems || admissionRating >= 50;
  const isFinalPassed = !hasFinalItems || finalPct >= 50;
  const isPassed = isAdmitted && isFinalPassed && Math.round(totalScore) >= 50;

  const gradeInfo = lookupScaleByScore(totalScore);
  let effectiveLetter = gradeInfo.letter;
  let effectiveGpa = gradeInfo.gpa;
  let effectiveTitle = gradeInfo.title;
  let effectiveBadge = gradeInfo.badge;

  if (hasRkItems && !isAdmitted) {
    effectiveLetter = "F";
    effectiveGpa = 0.0;
    effectiveTitle = "Недопуск";
    effectiveBadge = "badge-pink";
  } else if (hasFinalItems && !isFinalPassed) {
    effectiveLetter = "F";
    effectiveGpa = 0.0;
    effectiveTitle = "Экзамен < 50";
    effectiveBadge = "badge-pink";
  }

  return {
    totalWeight: Math.round(totalWeight * 10) / 10,
    totalScore,
    semesterPoints: Math.round(rkEarned * scale * 10) / 10,
    semesterMax: Math.round(rkWeight * scale * 10) / 10,
    finalPoints: Math.round(finalEarned * scale * 10) / 10,
    finalMax: Math.round(finalWeight * scale * 10) / 10,
    admissionRating,
    isAdmitted,
    hasRkItems,
    hasFinalItems,
    finalPct,
    isFinalPassed,
    isPassed,
    letter: effectiveLetter,
    gpa: effectiveGpa,
    title: effectiveTitle,
    badge: effectiveBadge
  };
}

function isItemsMode(course) {
  if (!course) return false;
  if (course.gradingMode === "items") return true;
  if (course.gradingMode === "simple") return false;
  return Array.isArray(course.items) && course.items.length > 0;
}

function isFxOrRetakeName(name) {
  const t = String(name || "").toLowerCase();
  return /(?:^|[\s\-_(/])fx(?:$|[\s\-_)/0-9])|fx\s*exam|final\s*fx|\bretake\b|\bre-?exam\b|пересдач|повторн\w*\s+экзам|доп\.?\s*экзам/i.test(t);
}

function isAttendanceName(name) {
  const t = String(name || "").toLowerCase();
  return /attendance|посещаем|қатысу/i.test(t);
}

function normalizeCourseData(course) {
  if (!course) return course;
  if (!Array.isArray(course.items)) course.items = [];

  // Move any Attendance item out of grade items into course.attendance (does NOT affect grade!)
  const cleanedItems = [];
  for (const it of course.items) {
    if (!it || isFxOrRetakeName(it.name)) continue;

    const cleanName = String(it.name || "")
      .replace(/^(assignment|quiz|forum|external tool|attendance)(?=[A-ZА-ЯЁ\s])/i, "")
      .replace(/^(\S+)\1$/i, "$1")
      .trim() || it.name;

    if (isAttendanceName(it.name) || isAttendanceName(cleanName)) {
      if (!course.attendance) {
        const max = parseFloat(it.maxScore) || 100;
        const sc = parseFloat(it.score);
        course.attendance = {
          score: Number.isNaN(sc) ? null : sc,
          maxScore: max,
          pct: !Number.isNaN(sc) && max > 0 ? Math.round((sc / max) * 1000) / 10 : null
        };
      }
      continue;
    }

    cleanedItems.push({ ...it, name: cleanName });
  }
  course.items = cleanedItems;

  const hasOverview = course.moodleOverviewGrade !== undefined && course.moodleOverviewGrade !== null;

  if (!course.gradingMode) {
    course.gradingMode = !hasOverview && course.items.length >= 2 ? "items" : "simple";
  }

  if (!course.syncedFromMoodle) return course;
  if (!hasOverview) return course;

  const ov = Math.round(Number(course.moodleOverviewGrade) * 10) / 10;
  const hasDetailFlags = Boolean(course.hasRealRk1 || course.hasRealRk2 || course.hasRealFinal);
  const sim = calculateCourseGrade(course.rk1, course.rk2, course.final);

  // If course already has an official Moodle overview grade (completed course),
  // keep it accurate and finalized unless user explicitly customized it
  if (!course.userModified) {
    course.isFinalized = true;
    if (!hasDetailFlags || (ov >= 50 && Math.abs(sim.totalScore - ov) > 8)) {
      course.rk1 = ov;
      course.rk2 = ov;
      course.final = ov;
    }
    if (course.gradingMode === "items" && course.items.every((i) => i.source === "moodle")) {
      course.gradingMode = "simple";
    }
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

/**
 * Unified source of truth for course score, letter, and GPA across sidebar, summary card, and CGPA.
 */
function getEffectiveCourseGrade(course) {
  const hasOverview = course.moodleOverviewGrade !== undefined && course.moodleOverviewGrade !== null;

  // Official Moodle Course total ALWAYS wins for synced courses that haven't been manually edited
  if (hasOverview && !course.userModified) {
    const ovScore = Math.round(Number(course.moodleOverviewGrade) * 10) / 10;
    const scale = lookupScaleByScore(ovScore);
    const details =
      isItemsMode(course) && course.items.length > 0
        ? calculateItemsGrade(course.items)
        : calculateCourseGrade(course.rk1, course.rk2, course.final);
    return {
      score: ovScore,
      letter: scale.letter,
      gpa: scale.gpa,
      badge: scale.badge,
      title: scale.title,
      source: "moodle",
      details
    };
  }

  if (isItemsMode(course) && course.items.length > 0) {
    const itRes = calculateItemsGrade(course.items);
    return {
      score: itRes.totalScore,
      letter: itRes.letter,
      gpa: itRes.gpa,
      badge: itRes.badge,
      title: itRes.title,
      source: "items",
      details: itRes
    };
  }

  const sim = calculateCourseGrade(course.rk1, course.rk2, course.final);
  return {
    score: sim.totalScore,
    letter: sim.letter,
    gpa: sim.gpa,
    badge: sim.badge,
    title: sim.title,
    source: "formula",
    details: sim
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

// =========================================================================
// STORAGE
// =========================================================================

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

function persistCourseMeta(course, patch) {
  if (!course || !course.moodleCourseId) return;
  state.metaOverrides[course.moodleCourseId] = {
    ...(state.metaOverrides[course.moodleCourseId] || {}),
    ...patch
  };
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

// =========================================================================
// TARGET GRADE CALCULATORS (SIMPLE & FLEXIBLE ITEMS)
// =========================================================================

function calculateRequiredFinalSimple(targetLetter, rk1, rk2) {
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

  const requiredScore = Math.ceil((targetObj.min - currentSem) / 0.4);
  if (requiredScore > 100) {
    return {
      status: "unreachable",
      requiredScore: null,
      message: `Оценка ${targetLetter} недостижима. Максимум при 100 на экзамене: ${maxPossibleTotal} (${maxGrade.letter}).`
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

function calculateRequiredForItems(targetLetter, items) {
  const targetObj = GRADING_SCALE.find((g) => g.letter === targetLetter);
  if (!targetObj || !items || items.length === 0) return null;

  const totalWeight = items.reduce((s, it) => s + Math.max(0, parseFloat(it.weight) || 0), 0);
  if (totalWeight <= 0) return null;
  const scale = 100 / totalWeight;

  let lockedEarned = 0;
  let unlockedWeight = 0;
  let unlockedCount = 0;

  items.forEach((it) => {
    const w = Math.max(0, parseFloat(it.weight) || 0) * scale;
    const max = Math.max(0.01, parseFloat(it.maxScore) || 100);
    const score = Math.min(max, Math.max(0, parseFloat(it.score) || 0));
    if (it.locked) {
      lockedEarned += (score / max) * w;
    } else {
      unlockedWeight += w;
      unlockedCount++;
    }
  });

  if (unlockedWeight <= 0 || unlockedCount === 0) {
    return { status: "all_locked" };
  }

  const maxPossible = Math.round((lockedEarned + unlockedWeight) * 10) / 10;
  const maxGrade = lookupScaleByScore(maxPossible);
  const neededFromUnlocked = targetObj.min - lockedEarned;
  const requiredPct = Math.ceil((neededFromUnlocked / unlockedWeight) * 100);

  if (requiredPct > 100) {
    return {
      status: "unreachable",
      requiredPct: null,
      message: `Оценка ${targetLetter} недостижима. Даже при 100% на всех оставшихся заданиях максимум: ${maxPossible} (${maxGrade.letter}).`
    };
  }

  const clampedPct = Math.max(0, requiredPct);
  return {
    status: clampedPct <= 50 ? "guaranteed" : "possible",
    requiredPct: clampedPct,
    unlockedCount,
    unlockedWeight: Math.round(unlockedWeight * 10) / 10,
    message: `Чтобы получить ${targetLetter}, на оставшихся ${unlockedCount} заданиях (${Math.round(unlockedWeight)}% веса) нужно набрать в среднем минимум:`
  };
}

// =========================================================================
// UI RENDERING
// =========================================================================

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

  if (icon) icon.classList.toggle("animate-spin", state.isSyncing);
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
    btn.className =
      sem === state.activeSemester
        ? "semester-tab px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer bg-[#1D4ED8] text-white"
        : "semester-tab px-4 py-2 rounded-lg text-xs font-semibold transition cursor-pointer text-[#52525C] hover:bg-[#F4F4F5] hover:text-[#020617]";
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
      const itemCount = Array.isArray(course.items) ? course.items.length : 0;

      return `
        <div data-id="${course.id}" class="course-item group ${isActive ? "active" : ""} ${excluded ? "opacity-55" : ""}">
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <span class="font-mono-num text-[11px] font-semibold text-[#1D4ED8] truncate max-w-[100px]">${escapeHtml(course.code || "AITU")}</span>
              <span class="text-[11px] text-[#52525C]">• ${course.credits} ECTS${itemCount > 0 && isItemsMode(course) ? ` • ${itemCount} зад.` : ""}${excluded ? " • вне GPA" : ""}</span>
            </div>
            <div class="text-xs font-medium text-[#020617] truncate mt-0.5">${escapeHtml(course.name)}</div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <div class="text-right font-mono-num">
              <div class="text-xs font-semibold text-[#020617]">${eff.score.toFixed(1)}</div>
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
      state.editWeightsMode = false;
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

function renderDynamicItemsSection(course) {
  const listEl = document.getElementById("dynamic-items-list");
  const sumPill = document.getElementById("items-weight-sum-pill");
  const normBtn = document.getElementById("normalize-weights-btn");
  const editBtn = document.getElementById("toggle-edit-weights-btn");
  if (!listEl) return;

  const items = Array.isArray(course.items) ? course.items : [];
  const totalWeight = Math.round(items.reduce((s, it) => s + (parseFloat(it.weight) || 0), 0) * 10) / 10;

  if (sumPill) {
    sumPill.textContent = `Сумма весов: ${totalWeight}%`;
    const isExact = Math.abs(totalWeight - 100) <= 0.5;
    sumPill.className = `px-2.5 py-1 rounded-full text-[11px] font-mono-num font-semibold ${
      items.length === 0 ? "bg-[#F4F4F5] text-[#52525C]" : isExact ? "badge-green" : "badge-pink"
    }`;
  }

  if (normBtn) {
    normBtn.classList.toggle("hidden", items.length === 0 || Math.abs(totalWeight - 100) <= 0.5);
  }

  if (editBtn) {
    editBtn.textContent = state.editWeightsMode ? "Готово" : "Настроить веса";
    editBtn.className = state.editWeightsMode
      ? "btn-brand px-2.5 py-1 text-[11px] !rounded-lg !shadow-none"
      : "btn-secondary px-2.5 py-1 text-[11px]";
  }

  if (items.length === 0) {
    listEl.innerHTML = `
      <div class="rounded-2xl bg-[#F4F4F5]/70 border border-dashed border-[#E4E4E7] p-6 text-center space-y-3">
        <div class="text-sm font-semibold text-[#020617]">Пока нет разбиения по заданиям</div>
        <p class="text-xs text-[#52525C] max-w-md mx-auto">
          Загрузите силлабус (PDF / DOCX / текст), чтобы ползунки под каждую домашку, лабу и экзамен создались сами с точными весами — или добавьте первое задание вручную.
        </p>
        <div class="flex flex-wrap justify-center gap-2 pt-1">
          <button id="inline-open-syllabus-btn" class="btn-brand px-4 py-2 text-xs !shadow-none">
            Загрузить силлабус (PDF / DOCX)
          </button>
          <button id="inline-add-first-item-btn" class="btn-secondary px-3.5 py-2 text-xs">
            + Добавить задание вручную
          </button>
        </div>
      </div>
    `;
    document.getElementById("inline-open-syllabus-btn")?.addEventListener("click", openSyllabusModal);
    document.getElementById("inline-add-first-item-btn")?.addEventListener("click", () => addNewItemToCourse(course));
    return;
  }

  const scale = totalWeight > 0 ? 100 / totalWeight : 0;

  listEl.innerHTML = items
    .map((item) => {
      const max = Math.max(0.01, parseFloat(item.maxScore) || 100);
      const score = Math.min(max, Math.max(0, parseFloat(item.score) || 0));
      const pct = Math.round((score / max) * 100);
      const w = Math.max(0, parseFloat(item.weight) || 0);
      const contrib = Math.round(((score / max) * w * scale) * 10) / 10;
      const cat = CATEGORY_META[item.category] || CATEGORY_META.general;
      const locked = Boolean(item.locked);
      const step = max <= 20 ? "0.5" : "1";
      const fill = locked ? "#9CA3AF" : "#2C7FFF";

      const editControls = state.editWeightsMode
        ? `
          <div class="grid grid-cols-12 gap-2 pt-2 mt-2 border-t border-[#E4E4E7]/80 text-xs">
            <input type="text" data-item-edit="name" data-item-id="${item.id}" value="${escapeHtml(item.name)}" class="academic-input col-span-5 px-2.5 py-1 text-xs" placeholder="Название">
            <select data-item-edit="category" data-item-id="${item.id}" class="academic-input col-span-2 px-1.5 py-1 text-[11px]">
              <option value="rk1" ${item.category === "rk1" ? "selected" : ""}>РК 1</option>
              <option value="rk2" ${item.category === "rk2" ? "selected" : ""}>РК 2</option>
              <option value="final" ${item.category === "final" ? "selected" : ""}>Final</option>
              <option value="general" ${item.category === "general" ? "selected" : ""}>Общее</option>
            </select>
            <div class="col-span-2 flex items-center gap-1">
              <input type="number" min="0" max="100" step="0.5" data-item-edit="weight" data-item-id="${item.id}" value="${w}" class="academic-input w-full px-1.5 py-1 text-center font-mono-num text-xs" title="Вес (%)">
              <span class="text-[11px] text-[#52525C]">%</span>
            </div>
            <div class="col-span-2 flex items-center gap-1">
              <input type="number" min="1" max="1000" step="1" data-item-edit="maxScore" data-item-id="${item.id}" value="${max}" class="academic-input w-full px-1.5 py-1 text-center font-mono-num text-xs" title="Макс. балл">
            </div>
            <div class="col-span-1 flex items-center justify-end gap-1">
              <button data-item-delete="${item.id}" class="btn-ghost px-1.5 py-1 text-xs text-[#701A75]" title="Удалить задание">✕</button>
            </div>
          </div>
        `
        : "";

      return `
        <div class="rounded-2xl p-4 border ${
          item.category === "final"
            ? "bg-[#DBEAFE]/25 border-[#DBEAFE]"
            : "bg-[#F4F4F5]/45 border-[#E4E4E7]/90"
        } space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-1.5 min-w-0">
              <span class="text-sm font-semibold text-[#020617] truncate">${escapeHtml(item.name)}</span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold ${cat.badge}">${cat.label}</span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-mono-num font-semibold bg-white border border-[#E4E4E7] text-[#020617]">вес ${w}%</span>
              <span class="text-[11px] font-mono-num text-[#52525C]" title="Вклад в итоговую оценку">+${contrib} б.</span>
              ${
                locked
                  ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-medium badge-green">🔒 Зафиксировано</span>`
                  : ""
              }
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <button data-item-toggle-lock="${item.id}" class="btn-ghost px-1.5 py-1 text-xs" title="${locked ? "Разблокировать ползунок" : "Зафиксировать оценку"}">
                ${locked ? "🔒" : "🔓"}
              </button>
              <input type="number" min="0" max="${max}" step="${step}" data-item-input="${item.id}" value="${score}" ${locked ? "disabled" : ""} class="academic-input w-16 px-2 py-1 text-center font-mono-num text-sm font-semibold">
              <span class="text-xs text-[#52525C] font-mono-num">/ ${max}</span>
            </div>
          </div>

          <input type="range" min="0" max="${max}" step="${step}" data-item-slider="${item.id}" value="${score}" ${locked ? "disabled" : ""} class="academic-slider" style="background: linear-gradient(to right, ${fill} 0%, ${fill} ${pct}%, #E4E4E7 ${pct}%, #E4E4E7 100%);">

          <div class="flex items-center justify-between text-[11px] text-[#52525C]">
            <span class="font-mono-num">0</span>
            <div class="flex items-center gap-1.5">
              <button data-item-quick="${item.id}" data-pct="50" ${locked ? "disabled" : ""} class="btn-secondary px-2 py-0.5 text-[10px] font-mono-num ${locked ? "opacity-40 cursor-not-allowed" : ""}">50%</button>
              <button data-item-quick="${item.id}" data-pct="75" ${locked ? "disabled" : ""} class="btn-secondary px-2 py-0.5 text-[10px] font-mono-num ${locked ? "opacity-40 cursor-not-allowed" : ""}">75%</button>
              <button data-item-quick="${item.id}" data-pct="90" ${locked ? "disabled" : ""} class="btn-secondary px-2 py-0.5 text-[10px] font-mono-num ${locked ? "opacity-40 cursor-not-allowed" : ""}">90%</button>
              <button data-item-quick="${item.id}" data-pct="100" ${locked ? "disabled" : ""} class="btn-secondary px-2 py-0.5 text-[10px] font-mono-num ${locked ? "opacity-40 cursor-not-allowed" : ""}">100%</button>
            </div>
            <span class="font-mono-num">${max} (${pct}%)</span>
          </div>

          ${editControls}
        </div>
      `;
    })
    .join("");

  // Bind slider & input events
  listEl.querySelectorAll("[data-item-slider]").forEach((slider) => {
    slider.addEventListener("input", (e) => {
      const id = slider.getAttribute("data-item-slider");
      const item = course.items.find((x) => x.id === id);
      if (!item || item.locked) return;
      item.score = parseFloat(e.target.value) || 0;
      course.userModified = true;
      persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
      saveSemesters();
      renderSummaryAndGpaOnly(course);

      // Update inline numeric input & slider fill smoothly without losing drag focus
      const inp = listEl.querySelector(`[data-item-input="${id}"]`);
      if (inp) inp.value = item.score;
      const pct = Math.round((item.score / Math.max(0.01, item.maxScore)) * 100);
      slider.style.background = `linear-gradient(to right, #2C7FFF 0%, #2C7FFF ${pct}%, #E4E4E7 ${pct}%, #E4E4E7 100%)`;
    });

    slider.addEventListener("change", () => {
      renderAll();
    });
  });

  listEl.querySelectorAll("[data-item-input]").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const id = inp.getAttribute("data-item-input");
      const item = course.items.find((x) => x.id === id);
      if (!item || item.locked) return;
      const max = Math.max(0.01, parseFloat(item.maxScore) || 100);
      item.score = Math.min(max, Math.max(0, parseFloat(e.target.value) || 0));
      course.userModified = true;
      persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
      saveSemesters();
      renderAll();
    });
  });

  listEl.querySelectorAll("[data-item-quick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-item-quick");
      const pct = parseFloat(btn.getAttribute("data-pct")) || 0;
      const item = course.items.find((x) => x.id === id);
      if (!item || item.locked) return;
      const max = Math.max(0.01, parseFloat(item.maxScore) || 100);
      item.score = Math.round((max * pct) / 100 * 10) / 10;
      course.userModified = true;
      persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
      saveSemesters();
      renderAll();
    });
  });

  listEl.querySelectorAll("[data-item-toggle-lock]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-item-toggle-lock");
      const item = course.items.find((x) => x.id === id);
      if (!item) return;
      item.locked = !item.locked;
      persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
      saveSemesters();
      renderAll();
    });
  });

  // Weight/Name/Category inline editing
  listEl.querySelectorAll("[data-item-edit]").forEach((el) => {
    el.addEventListener("change", () => {
      const field = el.getAttribute("data-item-edit");
      const id = el.getAttribute("data-item-id");
      const item = course.items.find((x) => x.id === id);
      if (!item) return;

      if (field === "name") item.name = el.value.trim() || item.name;
      else if (field === "category") item.category = el.value;
      else if (field === "weight") item.weight = Math.min(100, Math.max(0, parseFloat(el.value) || 0));
      else if (field === "maxScore") {
        item.maxScore = Math.min(1000, Math.max(1, parseFloat(el.value) || 100));
        item.score = Math.min(item.score, item.maxScore);
      }

      course.userModified = true;
      persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
      saveSemesters();
      renderAll();
    });
  });

  listEl.querySelectorAll("[data-item-delete]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-item-delete");
      course.items = course.items.filter((x) => x.id !== id);
      course.userModified = true;
      persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
      saveSemesters();
      renderAll();
    });
  });
}

function renderSummaryCardOnly(course) {
  const eff = getEffectiveCourseGrade(course);
  const details = eff.details;
  const itemsActive = isItemsMode(course);
  const locks = getCourseLocks(course);
  const allItemsLocked = itemsActive && course.items.length > 0 && course.items.every((i) => i.locked);
  const isAllLocked = itemsActive ? allItemsLocked : locks.all;

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setText("summary-total-score", eff.score.toFixed(1));
  setText("summary-letter", eff.letter);
  setText("summary-title", eff.title);
  setText("summary-gpa", eff.gpa.toFixed(2));
  setText("breakdown-sem", details.semesterPoints.toFixed(1));
  setText("breakdown-sem-max", `/${details.semesterMax}`);
  setText("breakdown-exam", details.finalPoints.toFixed(1));
  setText("breakdown-exam-max", `/${details.finalMax}`);

  const gradeTile = document.getElementById("summary-grade-tile");
  if (gradeTile) {
    gradeTile.className = `rounded-[14px] p-3.5 border border-transparent ${eff.badge}`;
  }

  const isEffectivePassed = eff.letter !== "F";

  const admBadge = document.getElementById("badge-admission");
  if (admBadge) {
    if (isAllLocked && isEffectivePassed) {
      admBadge.textContent = "Курс завершён";
      admBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-green";
    } else if (details.isAdmitted) {
      admBadge.textContent = `Допущен (${details.admissionRating}%)`;
      admBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-green";
    } else {
      admBadge.textContent = `Недопуск (${details.admissionRating}% < 50)`;
      admBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-pink";
    }
  }

  const examBadge = document.getElementById("badge-exam");
  if (examBadge) {
    const examScoreVal = itemsActive ? details.finalPct : details.final;
    if (isAllLocked && isEffectivePassed) {
      examBadge.textContent = `Итог: ${eff.letter} (${eff.score.toFixed(1)})`;
      examBadge.className = `px-2.5 py-1 rounded-full text-xs font-medium ${eff.badge}`;
    } else if (itemsActive && !details.hasFinalItems) {
      examBadge.textContent = "Без отдельного Final";
      examBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium bg-[#F4F4F5] text-[#52525C]";
    } else if (details.isFinalPassed) {
      examBadge.textContent = `Экзамен сдан (${examScoreVal})`;
      examBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-green";
    } else {
      examBadge.textContent = `Экзамен < 50 (${examScoreVal})`;
      examBadge.className = "px-2.5 py-1 rounded-full text-xs font-medium badge-pink";
    }
  }

  const bar = document.getElementById("score-progress-bar");
  if (bar) {
    bar.style.width = `${Math.min(100, eff.score)}%`;
    bar.style.backgroundColor = !isEffectivePassed ? "#A21CAF" : eff.score >= 90 ? "#15803D" : "#1D4ED8";
  }
}

function renderSummaryAndGpaOnly(course) {
  renderSummaryCardOnly(course);
  renderCourseList();
  renderTargetSolver();
  renderGpaMetrics();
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

  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  setText("active-course-code", course.code || "AITU");
  setText("active-course-name", course.name);

  const creditsInput = document.getElementById("active-course-credits-input");
  if (creditsInput && document.activeElement !== creditsInput) creditsInput.value = course.credits;

  const includeCb = document.getElementById("active-course-include-gpa");
  if (includeCb) includeCb.checked = course.includeInGpa !== false;

  const moveSel = document.getElementById("move-course-semester-select");
  if (moveSel) moveSel.value = state.activeSemester;

  const attPill = document.getElementById("attendance-info-pill");
  const attVal = document.getElementById("attendance-info-value");
  if (attPill && attVal) {
    if (course.attendance && (course.attendance.maxScore || course.attendance.score !== null)) {
      attPill.classList.remove("hidden");
      const maxAtt = course.attendance.maxScore || 100;
      const scAtt = course.attendance.score;
      const pctAtt = course.attendance.pct;
      if (scAtt !== null && scAtt !== undefined) {
        attVal.textContent = `${scAtt} / ${maxAtt}${pctAtt !== null ? ` (${pctAtt}%)` : ""}`;
        attPill.className =
          pctAtt !== null && pctAtt < 70
            ? "px-3 py-1 rounded-full badge-pink text-xs font-medium"
            : "px-3 py-1 rounded-full badge-purple text-xs font-medium";
      } else {
        attVal.textContent = `макс. ${maxAtt}`;
        attPill.className = "px-3 py-1 rounded-full badge-purple text-xs font-medium";
      }
    } else {
      attPill.classList.add("hidden");
    }
  }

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

  // Mode toggle styling
  const itemsActive = isItemsMode(course);
  const modeItemsBtn = document.getElementById("mode-items-btn");
  const modeSimpleBtn = document.getElementById("mode-simple-btn");

  if (modeItemsBtn) {
    modeItemsBtn.className = itemsActive
      ? "px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer bg-white text-[#020617] shadow-xs"
      : "px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer text-[#52525C] hover:text-[#020617]";
  }
  if (modeSimpleBtn) {
    modeSimpleBtn.className = !itemsActive
      ? "px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer bg-white text-[#020617] shadow-xs"
      : "px-2.5 py-1 rounded-md text-[11px] font-semibold transition cursor-pointer text-[#52525C] hover:text-[#020617]";
  }

  document.getElementById("items-mode-container")?.classList.toggle("hidden", !itemsActive);
  document.getElementById("simple-mode-container")?.classList.toggle("hidden", itemsActive);

  renderSummaryCardOnly(course);

  if (itemsActive) {
    const allItemsLocked = course.items.length > 0 && course.items.every((i) => i.locked);
    document.getElementById("course-locked-pill")?.classList.toggle("hidden", !allItemsLocked);
    const sub = document.getElementById("sliders-subtitle");
    if (sub) {
      sub.textContent = allItemsLocked
        ? "Все задания уже выставлены и зафиксированы (можно нажать 🔓 для моделирования)"
        : "Отдельный ползунок под каждое задание с его весом из силлабуса или Moodle";
    }
    renderDynamicItemsSection(course);
  } else {
    const locks = getCourseLocks(course);
    document.getElementById("course-locked-pill")?.classList.toggle("hidden", !locks.all);
    const sub = document.getElementById("sliders-subtitle");
    if (sub) {
      sub.textContent = locks.all
        ? "Итоговая оценка уже выставлена в Moodle — ползунки заблокированы"
        : "Классический расчёт РК 1 (30%) + РК 2 (30%) + Final (40%)";
    }

    const setLockTag = (id, locked) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle("hidden", !locked);
      if (locked) el.textContent = "🔒 Зафиксировано";
    };
    setLockTag("rk1-source-tag", locks.rk1);
    setLockTag("rk2-source-tag", locks.rk2);
    setLockTag("final-source-tag", locks.final);

    updateSliderVisual("slider-rk1", "input-rk1", "rk1", course.rk1, locks.rk1);
    updateSliderVisual("slider-rk2", "input-rk2", "rk2", course.rk2, locks.rk2);
    updateSliderVisual("slider-final", "input-final", "final", course.final, locks.final);
  }
}

function renderTargetSolver() {
  const course = getActiveCourse();
  if (!course) return;

  const btnBox = document.getElementById("target-grade-buttons");
  const resultBox = document.getElementById("target-result-container");
  const itemsActive = isItemsMode(course);

  if (itemsActive) {
    if (course.items.length === 0) {
      if (btnBox) btnBox.innerHTML = "";
      if (resultBox) {
        resultBox.innerHTML = `<div class="rounded-xl p-4 bg-[#F4F4F5] text-xs text-[#52525C]">Загрузите силлабус или добавьте задания, чтобы рассчитать целевую оценку.</div>`;
      }
      return;
    }

    const res = calculateRequiredForItems(state.targetLetter, course.items);
    if (res && res.status === "all_locked") {
      if (btnBox) btnBox.innerHTML = "";
      const eff = getEffectiveCourseGrade(course);
      if (resultBox) {
        resultBox.innerHTML = `
          <div class="rounded-xl p-4 bg-[#F4F4F5] border border-[#E4E4E7] text-xs text-[#52525C]">
            <strong class="text-[#020617]">Все задания зафиксированы (${eff.score.toFixed(1)} • ${eff.letter}).</strong>
            Разблокируйте (🔓) любое задание, чтобы рассчитать нужный балл.
          </div>
        `;
      }
      return;
    }

    renderTargetLetterButtons(btnBox);
    if (!resultBox || !res) return;

    if (res.status === "unreachable") {
      resultBox.innerHTML = `
        <div class="rounded-xl p-4 badge-pink text-xs leading-relaxed">
          <div class="font-semibold mb-0.5">Цель недостижима</div>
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
              <span class="font-mono-num text-2xl font-bold">${res.requiredPct}%</span>
              <span class="opacity-80">от максимума по каждому оставшемуся заданию</span>
            </div>
          </div>
          <button id="apply-target-items-btn" class="btn-brand px-3.5 py-2 text-xs !shadow-none shrink-0">
            Установить на ползунки
          </button>
        </div>
      `;

      document.getElementById("apply-target-items-btn")?.addEventListener("click", () => {
        course.items.forEach((it) => {
          if (!it.locked) {
            const max = Math.max(0.01, parseFloat(it.maxScore) || 100);
            it.score = Math.round(((max * res.requiredPct) / 100) * 10) / 10;
          }
        });
        course.userModified = true;
        persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
        saveSemesters();
        renderAll();
      });
    }
    return;
  }

  // Simple 60/40 Target Solver
  const locks = getCourseLocks(course);
  if (locks.final) {
    if (btnBox) btnBox.innerHTML = "";
    if (resultBox) {
      const eff = getEffectiveCourseGrade(course);
      resultBox.innerHTML = `
        <div class="rounded-xl p-4 bg-[#F4F4F5] border border-[#E4E4E7] text-xs text-[#52525C] leading-relaxed">
          <strong class="text-[#020617]">Оценка уже выставлена в Moodle (${eff.score.toFixed(1)} • ${eff.letter}).</strong>
          Изменить итоговый балл по этому предмету уже нельзя.
        </div>
      `;
    }
    return;
  }

  renderTargetLetterButtons(btnBox);
  const res = calculateRequiredFinalSimple(state.targetLetter, course.rk1, course.rk2);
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

function renderTargetLetterButtons(btnBox) {
  if (!btnBox) return;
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
// SYLLABUS MODAL & PARSER UI
// =========================================================================

function openSyllabusModal() {
  const course = getActiveCourse();
  if (!course) return;
  state.syllabusDraftItems = Array.isArray(course.items) && course.items.length > 0
    ? JSON.parse(JSON.stringify(course.items))
    : [];

  const statusEl = document.getElementById("syllabus-file-status");
  if (statusEl) statusEl.textContent = "Обрабатывается локально в браузере, без API-ключей";

  renderSyllabusPreview();
  document.getElementById("syllabus-modal")?.classList.remove("hidden");
}

function normalizeItemsWeights(items) {
  const sum = items.reduce((s, it) => s + Math.max(0, parseFloat(it.weight) || 0), 0);
  if (sum <= 0) return items;
  let running = 0;
  return items.map((it, idx) => {
    if (idx === items.length - 1) {
      return { ...it, weight: Math.max(0, Math.round((100 - running) * 10) / 10) };
    }
    const scaled = Math.round(((Math.max(0, parseFloat(it.weight) || 0) / sum) * 100) * 10) / 10;
    running += scaled;
    return { ...it, weight: scaled };
  });
}

function renderSyllabusPreview() {
  const section = document.getElementById("syllabus-preview-section");
  const listEl = document.getElementById("syllabus-preview-list");
  const sumEl = document.getElementById("syllabus-preview-sum");
  if (!section || !listEl) return;

  if (state.syllabusDraftItems.length === 0) {
    section.classList.add("hidden");
    return;
  }

  section.classList.remove("hidden");
  const totalWeight = Math.round(state.syllabusDraftItems.reduce((s, it) => s + (parseFloat(it.weight) || 0), 0) * 10) / 10;

  if (sumEl) {
    sumEl.textContent = `Сумма: ${totalWeight}%`;
    sumEl.className = `px-2 py-0.5 rounded-full text-[11px] font-mono-num font-semibold ${
      Math.abs(totalWeight - 100) <= 0.5 ? "badge-green" : "badge-pink"
    }`;
  }

  listEl.innerHTML = state.syllabusDraftItems
    .map((it, idx) => `
      <div class="grid grid-cols-12 gap-2 items-center p-2 rounded-xl bg-[#F4F4F5] border border-[#E4E4E7]">
        <input type="text" data-draft-field="name" data-idx="${idx}" value="${escapeHtml(it.name)}" class="academic-input col-span-5 px-2 py-1 text-xs" placeholder="Название задания">
        <select data-draft-field="category" data-idx="${idx}" class="academic-input col-span-2 px-1.5 py-1 text-[11px]">
          <option value="rk1" ${it.category === "rk1" ? "selected" : ""}>РК 1</option>
          <option value="rk2" ${it.category === "rk2" ? "selected" : ""}>РК 2</option>
          <option value="final" ${it.category === "final" ? "selected" : ""}>Final</option>
          <option value="general" ${it.category === "general" ? "selected" : ""}>Общее</option>
        </select>
        <div class="col-span-2 flex items-center gap-1">
          <input type="number" min="0" max="100" step="0.5" data-draft-field="weight" data-idx="${idx}" value="${it.weight}" class="academic-input w-full px-1.5 py-1 text-center font-mono-num text-xs" title="Вес %">
          <span class="text-[11px] text-[#52525C]">%</span>
        </div>
        <div class="col-span-2 flex items-center gap-1">
          <input type="number" min="1" max="1000" step="1" data-draft-field="maxScore" data-idx="${idx}" value="${it.maxScore || 100}" class="academic-input w-full px-1.5 py-1 text-center font-mono-num text-xs" title="Макс. балл">
        </div>
        <div class="col-span-1 text-right">
          <button data-draft-remove="${idx}" class="btn-ghost px-1.5 py-1 text-xs text-[#701A75]">✕</button>
        </div>
      </div>
    `)
    .join("");

  listEl.querySelectorAll("[data-draft-field]").forEach((el) => {
    el.addEventListener("change", () => {
      const idx = parseInt(el.getAttribute("data-idx"), 10);
      const field = el.getAttribute("data-draft-field");
      const item = state.syllabusDraftItems[idx];
      if (!item) return;

      if (field === "name") item.name = el.value.trim() || item.name;
      else if (field === "category") item.category = el.value;
      else if (field === "weight") item.weight = Math.min(100, Math.max(0, parseFloat(el.value) || 0));
      else if (field === "maxScore") item.maxScore = Math.min(1000, Math.max(1, parseFloat(el.value) || 100));

      renderSyllabusPreview();
    });
  });

  listEl.querySelectorAll("[data-draft-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.getAttribute("data-draft-remove"), 10);
      state.syllabusDraftItems.splice(idx, 1);
      renderSyllabusPreview();
    });
  });
}

async function handleSyllabusFileSelected(file) {
  if (!file) return;
  const statusEl = document.getElementById("syllabus-file-status");
  if (statusEl) statusEl.textContent = `Читаем файл «${file.name}»...`;

  try {
    const text = await window.AituSyllabusParser.extractTextFromFile(file);
    const textarea = document.getElementById("syllabus-raw-textarea");
    if (textarea) textarea.value = text.slice(0, 12000);

    const parsed = window.AituSyllabusParser.parseSyllabusText(text);
    if (parsed.items.length > 0) {
      state.syllabusDraftItems = parsed.items;
      if (statusEl) {
        statusEl.textContent = `Готово: найдено ${parsed.items.length} элементов (сумма ${parsed.totalWeight}%) из «${file.name}»`;
      }
      renderSyllabusPreview();
    } else {
      if (statusEl) {
        statusEl.textContent = `Файл «${file.name}» прочитан, но таблица весов не распознана — отредактируйте текст ниже или выберите шаблон.`;
      }
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = `Ошибка: ${err.message}`;
  }
}

function addNewItemToCourse(course) {
  if (!course) return;
  if (!Array.isArray(course.items)) course.items = [];
  const nextNum = course.items.length + 1;
  course.items.push({
    id: `manual_${Date.now()}`,
    name: `Assignment ${nextNum}`,
    category: "rk1",
    weight: 10,
    maxScore: 100,
    score: 0,
    locked: false,
    source: "manual"
  });
  course.gradingMode = "items";
  course.userModified = true;
  state.editWeightsMode = true;
  persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
  saveSemesters();
  renderAll();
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

      const isUngraded =
        (course.moodleOverviewGrade === null || course.moodleOverviewGrade === undefined) &&
        !course.hasRealRk1 &&
        !course.hasRealRk2 &&
        !course.hasRealFinal &&
        !(Array.isArray(course.items) && course.items.some((i) => i.locked));

      const hydrated = {
        ...course,
        credits: meta && meta.credits !== undefined ? meta.credits : course.credits,
        includeInGpa:
          meta && meta.includeInGpa !== undefined
            ? meta.includeInGpa
            : course.includeInGpa !== undefined
            ? course.includeInGpa
            : !isUngraded,
        items: meta && Array.isArray(meta.customItems) && meta.customItems.length > 0 ? meta.customItems : course.items || [],
        gradingMode: meta && meta.gradingMode ? meta.gradingMode : course.gradingMode
      };

      merged[targetSem].push(normalizeCourseData(hydrated));
      total++;
    });
  });

  state.semesters = merged;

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
      if (!wasReady) triggerExtensionSync();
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

    imported.push(
      normalizeCourseData({
        id: `paste_${Date.now()}_${idx}`,
        name: cleanName,
        code: `AITU-${idx + 1}`,
        credits: 5,
        rk1: base,
        rk2: base,
        final: base,
        items: [],
        gradingMode: "simple",
        includeInGpa: ov !== null,
        moodleOverviewGrade: ov,
        syncedFromMoodle: true
      })
    );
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
    btn.className =
      tab === state.activeSyncTab
        ? "sync-tab-btn py-2 px-2 rounded-lg text-xs font-semibold cursor-pointer transition bg-white text-[#020617] shadow-xs"
        : "sync-tab-btn py-2 px-2 rounded-lg text-xs font-semibold cursor-pointer transition text-[#52525C] hover:text-[#020617]";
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
      state.editWeightsMode = false;
      syncActiveCourseForSemester();
      renderAll();
    });
  });

  // Move active course to another semester
  document.getElementById("move-course-semester-select")?.addEventListener("change", (e) => {
    const newSem = e.target.value;
    const course = getActiveCourse();
    if (!course || newSem === state.activeSemester) return;

    state.semesters[state.activeSemester] = state.semesters[state.activeSemester].filter((c) => c.id !== course.id);
    state.semesters[newSem].push(course);
    if (course.moodleCourseId) state.semesterOverrides[course.moodleCourseId] = newSem;
    state.activeSemester = newSem;
    state.activeCourseId = course.id;
    saveSemesters();
    renderAll();
  });

  // Edit ECTS credits
  document.getElementById("active-course-credits-input")?.addEventListener("change", (e) => {
    const course = getActiveCourse();
    if (!course) return;
    const credits = Math.min(15, Math.max(0, parseInt(e.target.value, 10) || 0));
    e.target.value = credits;
    course.credits = credits;
    persistCourseMeta(course, { credits });
    saveSemesters();
    renderAll();
  });

  // Toggle "Include in GPA"
  document.getElementById("active-course-include-gpa")?.addEventListener("change", (e) => {
    const course = getActiveCourse();
    if (!course) return;
    course.includeInGpa = Boolean(e.target.checked);
    persistCourseMeta(course, { includeInGpa: course.includeInGpa });
    saveSemesters();
    renderAll();
  });

  // Switch between Flexible Per-Assignment mode & Classic 60/40 mode
  document.getElementById("mode-items-btn")?.addEventListener("click", () => {
    const course = getActiveCourse();
    if (!course) return;
    course.gradingMode = "items";
    persistCourseMeta(course, { gradingMode: "items" });
    saveSemesters();
    renderAll();
  });

  document.getElementById("mode-simple-btn")?.addEventListener("click", () => {
    const course = getActiveCourse();
    if (!course) return;
    course.gradingMode = "simple";
    persistCourseMeta(course, { gradingMode: "simple" });
    saveSemesters();
    renderAll();
  });

  // Dynamic items toolbar actions
  document.getElementById("toggle-edit-weights-btn")?.addEventListener("click", () => {
    state.editWeightsMode = !state.editWeightsMode;
    renderActiveCourse();
  });

  document.getElementById("add-item-inline-btn")?.addEventListener("click", () => {
    addNewItemToCourse(getActiveCourse());
  });

  document.getElementById("normalize-weights-btn")?.addEventListener("click", () => {
    const course = getActiveCourse();
    if (!course || !course.items.length) return;
    course.items = normalizeItemsWeights(course.items);
    course.userModified = true;
    persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
    saveSemesters();
    renderAll();
  });

  // Syllabus Modal Events
  document.getElementById("open-syllabus-modal-btn")?.addEventListener("click", openSyllabusModal);
  document.getElementById("close-syllabus-modal")?.addEventListener("click", () => {
    document.getElementById("syllabus-modal")?.classList.add("hidden");
  });

  const fileInput = document.getElementById("syllabus-file-input");
  fileInput?.addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) handleSyllabusFileSelected(file);
    e.target.value = "";
  });

  const dropzone = document.getElementById("syllabus-dropzone");
  if (dropzone) {
    dropzone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropzone.classList.add("border-[#2C7FFF]", "bg-[#DBEAFE]/30");
    });
    dropzone.addEventListener("dragleave", () => {
      dropzone.classList.remove("border-[#2C7FFF]", "bg-[#DBEAFE]/30");
    });
    dropzone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropzone.classList.remove("border-[#2C7FFF]", "bg-[#DBEAFE]/30");
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleSyllabusFileSelected(file);
    });
  }

  document.querySelectorAll("[data-syllabus-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.getAttribute("data-syllabus-preset");
      state.syllabusDraftItems = window.AituSyllabusParser.getPresetItems(key);
      renderSyllabusPreview();
    });
  });

  document.getElementById("parse-syllabus-text-btn")?.addEventListener("click", () => {
    const text = document.getElementById("syllabus-raw-textarea")?.value || "";
    const parsed = window.AituSyllabusParser.parseSyllabusText(text);
    if (parsed.items.length === 0) {
      alert("Не удалось найти веса в тексте. Укажите строки формата: «Assignment 1 — 10%» или «5 labs (4% each)».");
      return;
    }
    state.syllabusDraftItems = parsed.items;
    renderSyllabusPreview();
  });

  document.getElementById("syllabus-normalize-btn")?.addEventListener("click", () => {
    state.syllabusDraftItems = normalizeItemsWeights(state.syllabusDraftItems);
    renderSyllabusPreview();
  });

  document.getElementById("syllabus-add-row-btn")?.addEventListener("click", () => {
    state.syllabusDraftItems.push({
      id: `syl_row_${Date.now()}`,
      name: `Задание ${state.syllabusDraftItems.length + 1}`,
      category: "rk1",
      weight: 10,
      maxScore: 100,
      score: 0,
      locked: false,
      source: "syllabus"
    });
    renderSyllabusPreview();
  });

  document.getElementById("apply-syllabus-btn")?.addEventListener("click", () => {
    const course = getActiveCourse();
    if (!course || state.syllabusDraftItems.length === 0) return;

    // Preserve any existing scores for items with matching names
    const prevByName = {};
    (course.items || []).forEach((old) => {
      prevByName[old.name.toLowerCase()] = old;
    });

    course.items = state.syllabusDraftItems.map((it, idx) => {
      const prev = prevByName[it.name.toLowerCase()];
      return {
        id: it.id || `syl_${Date.now()}_${idx}`,
        name: it.name,
        category: it.category || "general",
        weight: parseFloat(it.weight) || 0,
        maxScore: parseFloat(it.maxScore) || 100,
        score: prev ? Math.min(parseFloat(it.maxScore) || 100, prev.score) : 0,
        locked: prev ? Boolean(prev.locked) : false,
        source: "syllabus"
      };
    });

    course.gradingMode = "items";
    course.userModified = true;
    state.editWeightsMode = false;
    persistCourseMeta(course, { customItems: course.items, gradingMode: "items" });
    saveSemesters();
    document.getElementById("syllabus-modal")?.classList.add("hidden");
    renderAll();
    showSyncBanner(`Силлабус применён: создано <strong>${course.items.length}</strong> ползунков для «${escapeHtml(course.name)}».`, "success");
  });

  // Simple 60/40 sliders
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

  // Moodle Sync Modal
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
    const newCourse = {
      id: "c_" + Date.now(),
      name,
      code,
      credits,
      rk1: 80,
      rk2: 80,
      final: 80,
      items: [],
      gradingMode: "items",
      includeInGpa: true
    };
    state.semesters[sem].push(newCourse);
    state.activeSemester = sem;
    state.activeCourseId = newCourse.id;
    saveSemesters();
    document.getElementById("new-course-name").value = "";
    document.getElementById("new-course-code").value = "";
    document.getElementById("add-course-modal")?.classList.add("hidden");
    renderAll();
  });

  // Close modals on Escape key or backdrop click
  ["syllabus-modal", "moodle-sync-modal", "add-course-modal"].forEach((modalId) => {
    const overlay = document.getElementById(modalId);
    overlay?.addEventListener("click", (e) => {
      if (e.target === overlay) overlay.classList.add("hidden");
    });
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      ["syllabus-modal", "moodle-sync-modal", "add-course-modal"].forEach((modalId) => {
        document.getElementById(modalId)?.classList.add("hidden");
      });
    }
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
