/**
 * AITU Grades Auto-Sync — Same-Origin Moodle Reader (runs on https://lms.astanait.edu.kz/*)
 * Reads grades directly from the user's loaded Moodle tab (same-origin, no chrome-extension Origin header,
 * avoids 403 WAF blocks) and syncs them into chrome.storage.local + AITU GRADES tabs.
 */

(function () {
  if (window.__AITU_MOODLE_READER_LOADED__) return;
  window.__AITU_MOODLE_READER_LOADED__ = true;

  const OVERVIEW_PATH = "/grade/report/overview/index.php";

  function parseMoodleNumber(raw) {
    if (raw === null || raw === undefined) return null;
    const cleaned = String(raw).replace(/\u00a0/g, " ").trim();
    if (!cleaned || cleaned === "-" || cleaned === "—" || cleaned.toLowerCase() === "error") {
      return null;
    }
    const match = cleaned.replace(",", ".").match(/-?\d+(?:\.\d+)?/);
    if (!match) return null;
    const num = parseFloat(match[0]);
    if (Number.isNaN(num)) return null;
    return Math.round(num * 100) / 100;
  }

  function parseRangeMax(rangeText) {
    if (!rangeText) return null;
    const cleaned = String(rangeText).replace(/\u00a0/g, " ").replace(",", ".");
    const nums = cleaned.match(/\d+(?:\.\d+)?/g);
    if (!nums || nums.length === 0) return null;
    return parseFloat(nums[nums.length - 1]);
  }

  function isFxOrRetakeItem(label) {
    const t = String(label || "").toLowerCase();
    return /(?:^|[\s\-_(/])fx(?:$|[\s\-_)/0-9])|fx\s*exam|final\s*fx|\bretake\b|\bre-?exam\b|пересдач|повторн\w*\s+экзам|доп\.?\s*экзам/i.test(t);
  }

  function isAttendanceItem(label) {
    const t = String(label || "").toLowerCase();
    return /attendance|посещаем|қатысу/i.test(t);
  }

  function extractCleanItemText(cell) {
    if (!cell) return "";
    // Clone cell and remove Moodle screen-reader / hidden spans that cause "AttendanceAttendance" or "AssignmentMidterm"
    const clone = cell.cloneNode(true);
    clone.querySelectorAll(".sr-only, .accesshide, .visually-hidden, .icon, img").forEach((el) => el.remove());
    return clone.textContent.replace(/\s+/g, " ").trim();
  }

  /**
   * Fetch exact course startdate timestamps using Moodle's same-origin AJAX service (if sesskey is present).
   * Returns a map { [courseId]: { startdate, enddate, category } }.
   */
  async function fetchEnrolledCourseDatesMap() {
    const map = {};
    try {
      // Extract sesskey from page HTML or logout link
      let sesskey = null;
      const skLink = document.querySelector('a[href*="sesskey="]');
      if (skLink) {
        const m = skLink.getAttribute("href").match(/sesskey=([a-zA-Z0-9]+)/);
        if (m) sesskey = m[1];
      }
      if (!sesskey) {
        const m = document.documentElement.innerHTML.match(/"sesskey"\s*:\s*"([a-zA-Z0-9]+)"/);
        if (m) sesskey = m[1];
      }
      if (!sesskey) return map;

      const res = await fetch(
        `${location.origin}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=core_course_get_enrolled_courses_by_timeline_classification`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify([
            {
              index: 0,
              methodname: "core_course_get_enrolled_courses_by_timeline_classification",
              args: {
                offset: 0,
                limit: 100,
                classification: "all",
                sort: "fullname"
              }
            }
          ])
        }
      );

      if (!res.ok) return map;
      const json = await res.json();
      const courses = json && json[0] && json[0].data && Array.isArray(json[0].data.courses) ? json[0].data.courses : [];
      for (const c of courses) {
        if (c && c.id) {
          map[String(c.id)] = {
            startdate: Number(c.startdate) || 0,
            enddate: Number(c.enddate) || 0,
            category: c.coursecategory || ""
          };
        }
      }
    } catch (_) {}
    return map;
  }

  /**
   * Splits courses into 1, 2, 3 semesters by 12-week blocks from academic year start (Sept 1):
   * - Weeks 0..11  (first 12 weeks)  -> 1 семестр
   * - Weeks 12..23 (next 12 weeks)   -> 2 семестр
   * - Weeks 24+    (next 12 weeks)   -> 3 семестр
   */
  function detectSemesterByDate(startDateSec, earliestStartSec) {
    if (!startDateSec || startDateSec <= 0) return null;

    const d = new Date(startDateSec * 1000);
    const month = d.getUTCMonth() + 1; // 1..12
    const year = d.getUTCFullYear();

    // Academic year begins September 1 (or anchor to earliest course start if earlier)
    const acadStartYear = month >= 8 ? year : year - 1;
    const sep1Sec = Math.floor(Date.UTC(acadStartYear, 8, 1) / 1000);
    const anchorSec = earliestStartSec && earliestStartSec > sep1Sec - 14 * 86400 && earliestStartSec < sep1Sec + 21 * 86400
      ? Math.min(sep1Sec, earliestStartSec)
      : sep1Sec;

    const diffWeeks = (startDateSec - anchorSec) / (7 * 86400);
    if (diffWeeks < 12) return "1";
    if (diffWeeks < 24) return "2";
    return "3";
  }

  function detectSemester(courseName, breadcrumbText, hasOverviewGrade, startDateSec, earliestStartSec) {
    // 1. Primary: 12-week date blocks from real course startdate!
    const byDate = detectSemesterByDate(startDateSec, earliestStartSec);
    if (byDate) return byDate;

    // 2. Explicit trimester / semester text in breadcrumbs or course name
    const combined = `${breadcrumbText || ""} ${courseName || ""}`.toLowerCase();
    let m = combined.match(/(?:trimester|semester|триместр|семестр|term|trim|sem)[\s\-_#:]*([123])\b/);
    if (m) return m[1];

    m = combined.match(/\b([123])(?:st|nd|rd|й|ой|ий)?[\s\-_]*(?:trimester|semester|триместр|семестр)\b/);
    if (m) return m[1];

    if (/\b(fall|autumn|осень|осенний)\b/.test(combined)) return "1";
    if (/\b(winter|зима|зимний)\b/.test(combined)) return "2";
    if (/\b(spring|summer|весна|весенний|лето)\b/.test(combined)) return "3";

    // 3. Fallback: completed courses -> 1, in-progress -> 2
    return hasOverviewGrade ? "1" : "2";
  }

  function extractRowGradePercent(tr) {
    const gradeCell = tr.querySelector("td.column-grade");
    const pctCell = tr.querySelector("td.column-percentage");
    const rangeCell = tr.querySelector("td.column-range");

    const gradeVal = gradeCell ? parseMoodleNumber(gradeCell.textContent) : null;
    const pctVal = pctCell ? parseMoodleNumber(pctCell.textContent) : null;
    const rangeMax = rangeCell ? parseRangeMax(rangeCell.textContent) : null;

    // If Moodle grade cell is "-", the item is ungraded
    if (gradeCell && gradeVal === null) return null;

    // Prioritize Moodle's own computed Percentage (handles 0–30, 0–40, 0–100 scales cleanly!)
    if (pctVal !== null && pctVal >= 0 && pctVal <= 100) {
      return Math.round(pctVal * 10) / 10;
    }
    if (gradeVal !== null && rangeMax && rangeMax > 0) {
      return Math.round(Math.min(100, Math.max(0, (gradeVal / rangeMax) * 100)) * 10) / 10;
    }
    if (gradeVal !== null && gradeVal >= 0 && gradeVal <= 100) {
      return Math.round(gradeVal * 10) / 10;
    }
    return null;
  }

  function parseOverviewDocument(doc) {
    const table =
      doc.querySelector("#overview-grade") ||
      doc.querySelector("table.overview-grade") ||
      doc.querySelector("table.generaltable");
    if (!table) return [];

    const rows = Array.from(table.querySelectorAll("tbody tr"));
    const courses = [];

    for (const row of rows) {
      // Moodle 4.x overview links often use /course/user.php?mode=grade&id=XXXX
      const link = row.querySelector(
        'a[href*="course/user.php"], a[href*="grade/report/user/index.php"], a[href*="course/view.php"], th.c0 a, td.c0 a, a'
      );
      if (!link) continue;

      const name = link.textContent.replace(/\s+/g, " ").trim();
      if (!name || name.length < 2) continue;

      const rawHref = link.getAttribute("href") || "";
      const idMatch = rawHref.match(/[?&]id=(\d+)/);
      const courseId = idMatch ? idMatch[1] : String(courses.length + 1);

      const linkCell = link.closest("th, td");
      const gradeCell = row.querySelector("td.c1") || (linkCell ? linkCell.nextElementSibling : null);
      const overviewGrade = gradeCell ? parseMoodleNumber(gradeCell.textContent) : null;

      // Always open Moodle's standard User Grade Report for that courseId
      const detailUrl = idMatch
        ? `${location.origin}/grade/report/user/index.php?id=${courseId}`
        : rawHref.startsWith("http")
        ? rawHref
        : `${location.origin}${rawHref.startsWith("/") ? "" : "/"}${rawHref}`;

      courses.push({ courseId, name, overviewGrade, detailUrl });
    }

    return courses;
  }

  function parseCourseDetailHtml(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const navEl = doc.querySelector('nav[aria-label="Navigation bar"], .breadcrumb, #page-navbar');
    const breadcrumbText = navEl ? navEl.textContent.replace(/\s+/g, " ").trim() : "";

    const rows = Array.from(doc.querySelectorAll("table.user-grade tbody tr, table.generaltable tbody tr"));
    let courseTotal = null;
    let rk1 = { val: null, prio: 0 };
    let rk2 = { val: null, prio: 0 };
    let finalExam = { val: null, prio: 0 };
    let attendance = null;

    // Extract individual gradable items with weights, max scores, and locked status
    const rawItems = [];
    let currentCategory = "general";

    for (const tr of rows) {
      const nameCell = tr.querySelector("th.column-itemname, td.column-itemname, th");
      if (!nameCell) continue;

      const rawLabel = extractCleanItemText(nameCell);
      const label = rawLabel.toLowerCase();
      if (!label) continue;

      // Always ignore FX / Retake exams (only for students who failed Final)
      if (isFxOrRetakeItem(label)) continue;

      // Capture Attendance separately — it does NOT count into the final grade!
      if (isAttendanceItem(label) && !tr.classList.contains("category")) {
        const gradeCell = tr.querySelector("td.column-grade");
        const rangeCell = tr.querySelector("td.column-range");
        const pctCell = tr.querySelector("td.column-percentage");
        const scoreVal = gradeCell ? parseMoodleNumber(gradeCell.textContent) : null;
        const maxVal = rangeCell ? parseRangeMax(rangeCell.textContent) || 100 : 100;
        const pctVal = pctCell ? parseMoodleNumber(pctCell.textContent) : null;
        const computedPct =
          pctVal !== null
            ? Math.round(pctVal * 10) / 10
            : scoreVal !== null && maxVal > 0
            ? Math.round((scoreVal / maxVal) * 1000) / 10
            : null;
        attendance = {
          score: scoreVal,
          maxScore: maxVal,
          pct: computedPct
        };
        continue;
      }

      const isCourseTotalRow =
        tr.classList.contains("courseitem") ||
        Boolean(tr.querySelector(".courseitem")) ||
        /course total|итоговая оценка за курс|итого за курс|жалпы баға/.test(label);

      const isCategoryTotalRow =
        tr.classList.contains("baggt") ||
        Boolean(tr.querySelector(".categoryitem")) ||
        /\btotal\b|итого/.test(label);

      const isCategoryHeader =
        tr.classList.contains("category") ||
        (!tr.querySelector("td.column-grade") && !isCourseTotalRow);

      // Track current category section as we walk down Moodle's grade tree
      if (isCategoryHeader) {
        if (/register\s*midterm|midterm|рк\s*1|rk\s*1/.test(label)) currentCategory = "rk1";
        else if (/register\s*endterm|endterm|рк\s*2|rk\s*2/.test(label)) currentCategory = "rk2";
        else if (/register\s*final|final\s*exam|\bfinal\b|экзамен/.test(label)) currentCategory = "final";
        continue;
      }

      const val = extractRowGradePercent(tr);

      if (isCourseTotalRow) {
        if (val !== null) courseTotal = val;
        continue;
      }

      if (val !== null) {
        if (/register\s*midterm/.test(label)) {
          const p = isCategoryTotalRow ? 4 : 3;
          if (p >= rk1.prio) rk1 = { val, prio: p };
        } else if (/(?:^|\b)(?:midterm|рк\s*1|rk\s*1|1st\s*attestation|attestation\s*1)(?:\b|$)/.test(label)) {
          const p = isCategoryTotalRow ? 2 : 1;
          if (p > rk1.prio) rk1 = { val, prio: p };
        }

        if (/register\s*endterm/.test(label)) {
          const p = isCategoryTotalRow ? 4 : 3;
          if (p >= rk2.prio) rk2 = { val, prio: p };
        } else if (/(?:^|\b)(?:endterm|рк\s*2|rk\s*2|2nd\s*attestation|attestation\s*2)(?:\b|$)/.test(label)) {
          const p = isCategoryTotalRow ? 2 : 1;
          if (p > rk2.prio) rk2 = { val, prio: p };
        }

        if (/register\s*final|final\s*exam/.test(label)) {
          const p = isCategoryTotalRow ? 4 : 3;
          if (p >= finalExam.prio) finalExam = { val, prio: p };
        } else if (/(?:^|\b)(?:final|экзамен|итоговый\s*контроль)(?:\b|$)/.test(label)) {
          const p = isCategoryTotalRow ? 2 : 1;
          if (p > finalExam.prio) finalExam = { val, prio: p };
        }
      }

      // Collect individual leaf gradable assignments/quizzes/exams (skip category totals)
      if (!isCategoryTotalRow) {
        const gradeCell = tr.querySelector("td.column-grade");
        const rangeCell = tr.querySelector("td.column-range");
        const weightCell = tr.querySelector("td.column-weight");
        const contribCell = tr.querySelector("td.column-contributiontocoursetotal");

        const rawGrade = gradeCell ? parseMoodleNumber(gradeCell.textContent) : null;
        const maxScore = rangeCell ? parseRangeMax(rangeCell.textContent) || 100 : 100;
        const weightPct = weightCell ? parseMoodleNumber(weightCell.textContent) : null;
        const contribPct = contribCell ? parseMoodleNumber(contribCell.textContent) : null;

        // Clean Moodle item title (strip redundant prefix like "AssignmentMidterm" or "AttendanceAttendance")
        const cleanName =
          rawLabel
            .replace(/^(assignment|quiz|forum|external tool|attendance)(?=[A-ZА-ЯЁ\s])/i, "")
            .replace(/^(\S+)\1$/i, "$1")
            .trim() || rawLabel;

        // Infer item category
        let itemCat = currentCategory;
        if (/final\s*exam|register\s*final|\bfinal\b|экзамен/.test(label)) itemCat = "final";
        else if (/endterm|рк\s*2|rk\s*2/.test(label)) itemCat = "rk2";
        else if (/midterm|рк\s*1|rk\s*1/.test(label)) itemCat = "rk1";

        const isGraded = rawGrade !== null;
        const clampedScore = isGraded ? Math.round(Math.min(maxScore, Math.max(0, rawGrade)) * 100) / 100 : 0;

        // Recover exact course-level weight from Moodle's Contribution column when available
        let inferredCourseWeight = null;
        if (isGraded && contribPct !== null && contribPct > 0 && clampedScore > 0 && maxScore > 0) {
          const ratio = clampedScore / maxScore;
          if (ratio > 0.05) {
            const w = contribPct / ratio;
            if (w > 0 && w <= 100) inferredCourseWeight = Math.round(w * 10) / 10;
          }
        }

        rawItems.push({
          name: cleanName.slice(0, 72),
          category: itemCat,
          rawWeight: weightPct,
          inferredCourseWeight,
          contribPct,
          maxScore,
          score: clampedScore,
          locked: isGraded,
          source: "moodle"
        });
      }
    }

    // Normalize extracted leaf item weights into course-level percentages summing to 100%
    const items = normalizeMoodleItems(rawItems);

    return {
      breadcrumbText,
      courseTotal,
      rk1: rk1.val,
      rk2: rk2.val,
      finalExam: finalExam.val,
      attendance,
      items
    };
  }

  function normalizeMoodleItems(rawItems) {
    if (!rawItems || rawItems.length === 0) return [];

    // Filter out FX exams, Attendance, and explicitly 0-weight items
    const nonFx = rawItems.filter((it) => !isFxOrRetakeItem(it.name) && !isAttendanceItem(it.name));
    const hasPositiveWeights = nonFx.some(
      (it) => (it.inferredCourseWeight && it.inferredCourseWeight > 0) || (it.rawWeight !== null && it.rawWeight > 0)
    );
    const filtered = hasPositiveWeights
      ? nonFx.filter((it) => it.inferredCourseWeight > 0 || it.rawWeight === null || it.rawWeight > 0)
      : nonFx;

    if (filtered.length === 0) return [];

    // Check if categories (rk1 / rk2 / final) exist so we preserve AITU 30 / 30 / 40 balance
    const hasFinal = filtered.some((it) => it.category === "final");
    const hasRk1 = filtered.some((it) => it.category === "rk1");
    const hasRk2 = filtered.some((it) => it.category === "rk2");

    const catBuckets = { rk1: [], rk2: [], final: [], general: [] };
    filtered.forEach((it) => {
      (catBuckets[it.category] || catBuckets.general).push(it);
    });

    const catTargets = {};
    if (hasFinal && (hasRk1 || hasRk2 || catBuckets.general.length > 0)) {
      catTargets.final = 40;
      const nonFinalCats = ["rk1", "rk2", "general"].filter((c) => catBuckets[c].length > 0);
      if (hasRk1 && hasRk2 && catBuckets.general.length === 0) {
        catTargets.rk1 = 30;
        catTargets.rk2 = 30;
      } else {
        const share = 60 / nonFinalCats.length;
        nonFinalCats.forEach((c) => (catTargets[c] = share));
      }
    } else {
      const activeCats = Object.keys(catBuckets).filter((c) => catBuckets[c].length > 0);
      const share = 100 / activeCats.length;
      activeCats.forEach((c) => (catTargets[c] = share));
    }

    const result = [];
    let idx = 0;

    for (const [cat, bucket] of Object.entries(catBuckets)) {
      if (bucket.length === 0) continue;
      const targetCatWeight = catTargets[cat] || 0;

      // Use inferredCourseWeight or rawWeight proportions within this category
      const rawWeights = bucket.map((it) => {
        if (it.inferredCourseWeight && it.inferredCourseWeight > 0) return it.inferredCourseWeight;
        if (it.rawWeight !== null && it.rawWeight > 0) return it.rawWeight;
        return 1;
      });
      const sumCat = rawWeights.reduce((a, b) => a + b, 0) || bucket.length;

      bucket.forEach((it, bIdx) => {
        const w = Math.round(((rawWeights[bIdx] / sumCat) * targetCatWeight) * 10) / 10;
        result.push({
          id: `m_item_${idx++}_${Date.now()}`,
          name: it.name,
          category: it.category,
          weight: w,
          maxScore: it.maxScore || 100,
          score: it.score || 0,
          locked: Boolean(it.locked),
          source: "moodle"
        });
      });
    }

    return result;
  }

  function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function scrapeGradesFromSameOrigin(onProgress) {
    // Detect login page
    if (location.pathname.includes("/login/")) {
      return {
        ok: false,
        code: "MOODLE_LOGIN_REQUIRED",
        error: "Войдите в lms.astanait.edu.kz в этой вкладке, затем обновите оценки."
      };
    }

    // 1. Read overview table directly from current DOM if we're already on overview/index.php,
    //    otherwise fetch overview/index.php same-origin!
    let overviewDoc = null;
    if (location.pathname.includes(OVERVIEW_PATH)) {
      overviewDoc = document;
    } else {
      const res = await fetch(`${location.origin}${OVERVIEW_PATH}`, { credentials: "same-origin" });
      if (!res.ok) {
        return {
          ok: false,
          code: `HTTP_${res.status}`,
          error: `Moodle вернул статус ${res.status}. Откройте lms.astanait.edu.kz/grade/report/overview/index.php вручную.`
        };
      }
      if (res.url && res.url.includes("/login/")) {
        return {
          ok: false,
          code: "MOODLE_LOGIN_REQUIRED",
          error: "Сначала войдите в lms.astanait.edu.kz в этом браузере."
        };
      }
      const html = await res.text();
      overviewDoc = new DOMParser().parseFromString(html, "text/html");
    }

    const overviewCourses = parseOverviewDocument(overviewDoc);
    if (overviewCourses.length === 0) {
      return {
        ok: false,
        code: "NO_COURSES",
        error: "Не найдено курсов на странице grade/report/overview/index.php."
      };
    }

    const semesters = { "1": [], "2": [], "3": [] };

    // Fetch exact course start dates from Moodle AJAX to split cleanly into 12-week semesters
    const courseDatesMap = await fetchEnrolledCourseDatesMap();
    const validStartDates = Object.values(courseDatesMap)
      .map((x) => x.startdate)
      .filter((ts) => ts && ts > 0);
    const earliestStartSec = validStartDates.length > 0 ? Math.min(...validStartDates) : null;

    // 2. Fetch course detail pages gently (2 at a time + 120ms pause) from same-origin to avoid WAF 403
    const BATCH_SIZE = 2;
    for (let i = 0; i < overviewCourses.length; i += BATCH_SIZE) {
      const batch = overviewCourses.slice(i, i + BATCH_SIZE);
      if (onProgress) {
        onProgress(`Загрузка из Moodle (${Math.min(i + batch.length, overviewCourses.length)} из ${overviewCourses.length})...`);
      }

      const detailsList = await Promise.all(
        batch.map(async (course) => {
          try {
            const res = await fetch(course.detailUrl, { credentials: "same-origin" });
            if (res.ok) {
              const html = await res.text();
              return parseCourseDetailHtml(html);
            }
          } catch (_) {}
          // Graceful fallback: never fail sync if a single course returns 403/timeout
          return { breadcrumbText: "", courseTotal: null, rk1: null, rk2: null, finalExam: null, attendance: null, items: [] };
        })
      );

      batch.forEach((course, idx) => {
        const det = detailsList[idx];
        const dateInfo = courseDatesMap[String(course.courseId)] || {};

        const exactMoodleTotal =
          course.overviewGrade !== null
            ? course.overviewGrade
            : det.courseTotal !== null
            ? det.courseTotal
            : null;

        const sem = detectSemester(
          course.name,
          `${dateInfo.category || ""} ${det.breadcrumbText || ""}`,
          exactMoodleTotal !== null,
          dateInfo.startdate || 0,
          earliestStartSec
        );

        const hasRealRk1 = det.rk1 !== null;
        const hasRealRk2 = det.rk2 !== null;
        const hasRealFinal = det.finalExam !== null;
        const detailedItems = Array.isArray(det.items) ? det.items : [];
        const isUngraded = exactMoodleTotal === null && !hasRealRk1 && !hasRealRk2 && !hasRealFinal && !detailedItems.some((i) => i.locked);

        // Finished courses (already have official Moodle Course total) default to clean finalized 60/40 display;
        // In-progress courses ("-" in overview) default to flexible per-assignment sliders!
        const isFinishedCourse = exactMoodleTotal !== null;

        const baseFallback = exactMoodleTotal !== null ? exactMoodleTotal : 0;
        const rk1 = hasRealRk1 ? det.rk1 : baseFallback;
        const rk2 = hasRealRk2 ? det.rk2 : (hasRealRk1 ? det.rk1 : baseFallback);
        const finalVal = hasRealFinal ? det.finalExam : (exactMoodleTotal !== null ? exactMoodleTotal : (hasRealRk1 ? det.rk1 : 0));

        semesters[sem].push({
          id: `moodle_${course.courseId}`,
          moodleCourseId: course.courseId,
          name: course.name,
          code: `AITU-${course.courseId}`,
          credits: 5,
          startDate: dateInfo.startdate || null,
          rk1,
          rk2,
          final: finalVal,
          hasRealRk1,
          hasRealRk2,
          hasRealFinal,
          isFinalized: isFinishedCourse,
          attendance: det.attendance || null,
          gradingMode: !isFinishedCourse && detailedItems.length >= 2 ? "items" : "simple",
          items: detailedItems,
          includeInGpa: !isUngraded,
          moodleOverviewGrade: exactMoodleTotal,
          syncedFromMoodle: true
        });
      });

      if (i + BATCH_SIZE < overviewCourses.length) {
        await delay(120);
      }
    }

    const result = {
      ok: true,
      totalCourses: overviewCourses.length,
      semesters,
      syncedAt: new Date().toISOString()
    };

    // Persist in extension storage so AITU GRADES reads it instantaneously
    chrome.storage.local.set({ aitu_synced_grades: result });
    return result;
  }

  // Listen for on-demand scrape commands from background.js
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== "SCRAPE_MOODLE_NOW") return false;

    scrapeGradesFromSameOrigin((progressText) => {
      chrome.runtime.sendMessage({ type: "MOODLE_SYNC_PROGRESS", message: progressText });
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err && err.message ? err.message : "Ошибка чтения Moodle" }));

    return true;
  });

  // Auto-sync silently whenever user opens overview/index.php OR finishes logging in after a pending sync
  function showMiniToast(text) {
    try {
      const el = document.createElement("div");
      el.style.cssText =
        "position:fixed;bottom:20px;right:20px;z-index:999999;background:#020617;color:#fff;padding:10px 14px;border-radius:12px;font:600 12px/1.4 -apple-system,Inter,sans-serif;box-shadow:0 8px 24px rgba(2,6,23,.28)";
      el.textContent = text;
      document.body.appendChild(el);
      setTimeout(() => el.remove(), 3500);
    } catch (_) {}
  }

  if (!location.pathname.includes("/login/")) {
    chrome.storage.local.get("aitu_sync_pending", (data) => {
      const shouldAutoRun =
        location.pathname.includes(OVERVIEW_PATH) || Boolean(data && data.aitu_sync_pending);
      if (!shouldAutoRun) return;

      chrome.storage.local.remove("aitu_sync_pending");
      scrapeGradesFromSameOrigin(null).then((res) => {
        if (res && res.ok) {
          chrome.runtime.sendMessage({ type: "MOODLE_AUTO_CACHED", payload: res });
          showMiniToast(`AITU GRADES: загружено ${res.totalCourses} предметов ✓`);
        }
      });
    });
  }
})();
