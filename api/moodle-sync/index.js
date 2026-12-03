/**
 * Azure Static Web Apps Function: POST /api/moodle-sync
 * Calls official AITU Moodle Web Service REST API using the student's Moodle security token.
 */

const MOODLE_BASE = "https://lms.astanait.edu.kz";

async function moodleCall(token, wsfunction, extra = {}) {
  const params = new URLSearchParams({
    wstoken: token,
    wsfunction,
    moodlewsrestformat: "json",
    ...extra
  });
  const res = await fetch(`${MOODLE_BASE}/webservice/rest/server.php?${params.toString()}`);
  const data = await res.json();
  if (data && data.exception) {
    throw new Error(data.message || data.errorcode || "Moodle API error");
  }
  return data;
}

function detectSemester(courseName, shortname, startdate) {
  const text = `${courseName} ${shortname}`.toLowerCase();
  const m = text.match(/(?:trimester|semester|триместр|семестр|term|trim|sem)[\s\-_#:]*([123])/);
  if (m) return m[1];
  const m2 = text.match(/\b([123])[\s\-_]*(?:trimester|semester|триместр|семестр)\b/);
  if (m2) return m2[1];

  if (startdate && startdate > 0) {
    const month = new Date(startdate * 1000).getUTCMonth() + 1;
    if ([8, 9, 10, 11].includes(month)) return "1";
    if ([12, 1, 2].includes(month)) return "2";
    return "3";
  }
  return "1";
}

function parseNum(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return Math.round(raw * 10) / 10;
  const s = String(raw).replace(",", ".").replace("%", "").trim();
  const m = s.match(/\d+(?:\.\d+)?/);
  return m ? Math.round(Math.min(100, Math.max(0, parseFloat(m[0]))) * 10) / 10 : null;
}

module.exports = async function (context, req) {
  if (req.method === "OPTIONS") {
    context.res = { status: 204 };
    return;
  }

  try {
    const token = (req.body && req.body.token ? String(req.body.token) : "").trim();
    if (!token) {
      context.res = { status: 400, body: { ok: false, error: "Укажите Moodle Web Service Token." } };
      return;
    }

    const siteInfo = await moodleCall(token, "core_webservice_get_site_info");
    const userid = siteInfo.userid;
    const coursesRaw = await moodleCall(token, "core_enrol_get_users_courses", { userid });

    const overviewMap = {};
    try {
      const ov = await moodleCall(token, "gradereport_overview_get_course_grades", { userid });
      for (const g of ov.grades || []) {
        overviewMap[g.courseid] = parseNum(g.rawgrade || g.grade);
      }
    } catch (_) {}

    const semesters = { "1": [], "2": [], "3": [] };

    for (const c of coursesRaw || []) {
      const cid = c.id;
      const cname = (c.fullname || c.displayname || `Course ${cid}`).trim();
      const shortname = (c.shortname || `CS-${cid}`).trim();
      const sem = detectSemester(cname, shortname, c.startdate);
      const overviewGrade = overviewMap[cid] ?? null;

      let rk1 = null;
      let rk2 = null;
      let finalExam = null;

      try {
        const rep = await moodleCall(token, "gradereport_user_get_grade_items", { courseid: cid, userid });
        const items = rep.usergrades && rep.usergrades[0] ? rep.usergrades[0].gradeitems || [] : [];
        for (const item of items) {
          const iname = (item.itemname || "").toLowerCase();
          const val = parseNum(item.percentageformatted || item.graderaw || item.gradeformatted);
          if (val === null) continue;
          if (/register midterm|midterm|рк\s*1|rk\s*1/.test(iname)) rk1 = val;
          else if (/register endterm|endterm|рк\s*2|rk\s*2/.test(iname)) rk2 = val;
          else if (/register final|final exam|final|экзамен|итоговый/.test(iname)) finalExam = val;
        }
      } catch (_) {}

      const fallback = overviewGrade !== null ? overviewGrade : 0;
      semesters[sem].push({
        id: `moodle_${cid}`,
        moodleCourseId: cid,
        name: cname,
        code: shortname.slice(0, 16),
        credits: 5,
        rk1: rk1 !== null ? rk1 : fallback,
        rk2: rk2 !== null ? rk2 : fallback,
        final: finalExam !== null ? finalExam : overviewGrade !== null ? overviewGrade : 70,
        moodleOverviewGrade: overviewGrade,
        syncedFromMoodle: true
      });
    }

    context.res = {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: {
        ok: true,
        studentName: siteInfo.fullname || "",
        totalCourses: semesters["1"].length + semesters["2"].length + semesters["3"].length,
        semesters
      }
    };
  } catch (err) {
    context.res = {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: { ok: false, error: err.message || String(err) }
    };
  }
};
