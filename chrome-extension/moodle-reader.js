/**
 * AITU Grades Auto-Sync — Same-Origin Moodle Reader (runs on https://lms.astanait.edu.kz/*)
 * Reads grades directly from the user's loaded Moodle tab (same-origin, no chrome-extension Origin header,
 * avoids 403 WAF blocks) and syncs them into chrome.storage.local + AITU GRADES tabs.
 */

(function () {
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

  function detectSemester(courseName, breadcrumbText) {
    const combined = `${breadcrumbText || ""} ${courseName || ""}`.toLowerCase();

    let m = combined.match(/(?:trimester|semester|триместр|семестр|term|trim|sem)[\s\-_#:]*([123])\b/);
    if (m) return m[1];

    m = combined.match(/\b([123])(?:st|nd|rd|й|ой|ий)?[\s\-_]*(?:trimester|semester|триместр|семестр)\b/);
    if (m) return m[1];

    if (/\b(fall|autumn|осень|осенний)\b/.test(combined)) return "1";
    if (/\b(winter|зима|зимний)\b/.test(combined)) return "2";
    if (/\b(spring|summer|весна|весенний|лето)\b/.test(combined)) return "3";

    return "1";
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
    const table = doc.querySelector("#overview-grade") || doc.querySelector("table.generaltable");
    if (!table) return [];

    const rows = Array.from(table.querySelectorAll("tbody tr"));
    const courses = [];

    for (const row of rows) {
      const link = row.querySelector('a[href*="grade/report/user/index.php"], a[href*="course/view.php"]');
      if (!link) continue;

      const name = link.textContent.replace(/\s+/g, " ").trim();
      if (!name) continue;

      const rawHref = link.getAttribute("href") || "";
      const idMatch = rawHref.match(/[?&]id=(\d+)/);
      const courseId = idMatch ? idMatch[1] : String(courses.length + 1);

      const linkCell = link.closest("th, td");
      const gradeCell = row.querySelector("td.c1") || (linkCell ? linkCell.nextElementSibling : null);
      const overviewGrade = gradeCell ? parseMoodleNumber(gradeCell.textContent) : null;

      const detailUrl = rawHref.startsWith("http")
        ? rawHref
        : rawHref.startsWith("/")
        ? `${location.origin}${rawHref}`
        : `${location.origin}/grade/report/user/index.php?id=${courseId}`;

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

    // Extract individual gradable items with weights, max scores, and locked status
    const rawItems = [];
    let currentCategory = "general";

    for (const tr of rows) {
      const nameCell = tr.querySelector("th.column-itemname, td.column-itemname, th");
      if (!nameCell) continue;

      const rawLabel = nameCell.textContent.replace(/\s+/g, " ").trim();
      const label = rawLabel.toLowerCase();
      if (!label) continue;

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

        // Clean Moodle item title (strip redundant "Assignment" icon labels)
        const cleanName = rawLabel
          .replace(/^(assignment|quiz|forum|external tool|attendance)\s+/i, "")
          .trim() || rawLabel;

        // Infer item category
        let itemCat = currentCategory;
        if (/final\s*exam|register\s*final|\bfinal\b|экзамен/.test(label)) itemCat = "final";
        else if (/endterm|рк\s*2|rk\s*2/.test(label)) itemCat = "rk2";
        else if (/midterm|рк\s*1|rk\s*1/.test(label)) itemCat = "rk1";

        const isGraded = rawGrade !== null;
        const clampedScore = isGraded ? Math.round(Math.min(maxScore, Math.max(0, rawGrade)) * 100) / 100 : 0;

        rawItems.push({
          name: cleanName.slice(0, 72),
          category: itemCat,
          rawWeight: weightPct,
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
      items
    };
  }

  function normalizeMoodleItems(rawItems) {
    if (!rawItems || rawItems.length === 0) return [];

    // Filter out 0-weight non-graded bonus/empty placeholders if real weighted items exist
    const hasPositiveWeights = rawItems.some((it) => it.rawWeight !== null && it.rawWeight > 0);
    const filtered = hasPositiveWeights
      ? rawItems.filter((it) => it.rawWeight === null || it.rawWeight > 0)
      : rawItems;

    // Group by category to check whether Moodle's column-weight is category-local (sums to ~100 inside RK1)
    // vs course-global (sums to ~100 across the whole course)
    const catWeights = { rk1: 0, rk2: 0, final: 0, general: 0 };
    filtered.forEach((it) => {
      if (it.rawWeight && it.rawWeight > 0) {
        catWeights[it.category] = (catWeights[it.category] || 0) + it.rawWeight;
      }
    });

    const totalRaw = Object.values(catWeights).reduce((a, b) => a + b, 0);
    const isCategoryLocal = totalRaw > 130 && (catWeights.rk1 > 50 || catWeights.rk2 > 50 || catWeights.final > 50);
    const aituCatScale = { rk1: 0.3, rk2: 0.3, final: 0.4, general: 0.3 };

    const weighted = filtered.map((it, idx) => {
      let w = it.rawWeight !== null && it.rawWeight > 0 ? it.rawWeight : null;
      if (w !== null && isCategoryLocal) {
        const catSum = catWeights[it.category] || 100;
        const catShare = aituCatScale[it.category] || 0.3;
        w = (w / catSum) * catShare * 100;
      }
      return {
        id: `m_item_${idx}_${Date.now()}`,
        name: it.name,
        category: it.category,
        weight: w !== null ? Math.round(w * 10) / 10 : Math.round((100 / filtered.length) * 10) / 10,
        maxScore: it.maxScore || 100,
        score: it.score || 0,
        locked: Boolean(it.locked),
        source: "moodle"
      };
    });

    return weighted;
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
          return { breadcrumbText: "", courseTotal: null, rk1: null, rk2: null, finalExam: null, items: [] };
        })
      );

      batch.forEach((course, idx) => {
        const det = detailsList[idx];
        const sem = detectSemester(course.name, det.breadcrumbText);

        const exactMoodleTotal =
          course.overviewGrade !== null
            ? course.overviewGrade
            : det.courseTotal !== null
            ? det.courseTotal
            : null;

        const hasRealRk1 = det.rk1 !== null;
        const hasRealRk2 = det.rk2 !== null;
        const hasRealFinal = det.finalExam !== null;
        const detailedItems = Array.isArray(det.items) ? det.items : [];
        const isUngraded = exactMoodleTotal === null && !hasRealRk1 && !hasRealRk2 && !hasRealFinal && !detailedItems.some((i) => i.locked);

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
          rk1,
          rk2,
          final: finalVal,
          hasRealRk1,
          hasRealRk2,
          hasRealFinal,
          gradingMode: detailedItems.length >= 2 ? "items" : "simple",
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

  // Auto-sync silently whenever the user opens grade/report/overview/index.php in Chrome!
  if (location.pathname.includes(OVERVIEW_PATH)) {
    scrapeGradesFromSameOrigin(null).then((res) => {
      if (res && res.ok) {
        chrome.runtime.sendMessage({ type: "MOODLE_AUTO_CACHED", payload: res });
      }
    });
  }
})();
