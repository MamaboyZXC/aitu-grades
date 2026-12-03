#!/usr/bin/env python3
"""
AITU Grades Local Server + Official Moodle Web Service Sync Proxy
Serves /public statically and provides POST /api/moodle-sync for Moodle REST API calls.
"""
import http.server
import socketserver
import os
import json
import re
import urllib.request
import urllib.parse
import urllib.error
from datetime import datetime

PORT = 8000
DIRECTORY = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")
MOODLE_BASE = "https://lms.astanait.edu.kz"


def moodle_call(token, wsfunction, extra_params=None):
    params = {
        "wstoken": token,
        "wsfunction": wsfunction,
        "moodlewsrestformat": "json"
    }
    if extra_params:
        params.update(extra_params)

    url = f"{MOODLE_BASE}/webservice/rest/server.php?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"User-Agent": "AITU-Grades-Portal/1.0"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        raw = resp.read().decode("utf-8")
        data = json.loads(raw)
        if isinstance(data, dict) and data.get("exception"):
            raise RuntimeError(data.get("message") or data.get("errorcode") or "Moodle API Error")
        return data


def detect_semester(course_name, shortname, startdate_ts):
    text = f"{course_name} {shortname}".lower()
    # Check explicit trimester / semester mentions in AITU Moodle course names
    m = re.search(r"(?:trimester|semester|триместр|семестр|term|trim|sem)[\s\-_#:]*([123])", text)
    if m:
        return int(m.group(1))
    m2 = re.search(r"\b([123])[\s\-_]*(?:trimester|semester|триместр|семестр)\b", text)
    if m2:
        return int(m2.group(1))

    # Fallback: AITU academic year has 3 trimesters (Sep–Nov = 1, Dec–Feb = 2, Mar–Jun = 3)
    if startdate_ts and startdate_ts > 0:
        try:
            month = datetime.utcfromtimestamp(startdate_ts).month
            if month in (8, 9, 10, 11):
                return 1
            elif month in (12, 1, 2):
                return 2
            else:
                return 3
        except Exception:
            pass
    return 1


def parse_numeric_grade(raw_val):
    if raw_val is None:
        return None
    if isinstance(raw_val, (int, float)):
        return round(float(raw_val), 1)
    s = str(raw_val).replace(",", ".").replace("%", "").strip()
    m = re.search(r"\d+(?:\.\d+)?", s)
    if m:
        return round(min(100.0, max(0.0, float(m.group(0)))), 1)
    return None


def sync_moodle_grades(token):
    site_info = moodle_call(token, "core_webservice_get_site_info")
    userid = site_info.get("userid")
    fullname = site_info.get("fullname", "")

    courses_raw = moodle_call(token, "core_enrol_get_users_courses", {"userid": userid})

    # Overview grades (same source as grade/report/overview/index.php)
    overview_map = {}
    try:
        ov = moodle_call(token, "gradereport_overview_get_course_grades", {"userid": userid})
        for g in ov.get("grades", []):
            overview_map[g.get("courseid")] = parse_numeric_grade(g.get("rawgrade") or g.get("grade"))
    except Exception:
        pass

    semesters = {"1": [], "2": [], "3": []}

    for c in courses_raw:
        cid = c.get("id")
        cname = (c.get("fullname") or c.get("displayname") or f"Course {cid}").strip()
        shortname = (c.get("shortname") or f"CS-{cid}").strip()
        sem = str(detect_semester(cname, shortname, c.get("startdate", 0)))

        overview_grade = overview_map.get(cid)
        rk1 = None
        rk2 = None
        final_exam = None

        # Try fetching detailed grade items (Register Midterm / Endterm / Final)
        try:
            report = moodle_call(token, "gradereport_user_get_grade_items", {"courseid": cid, "userid": userid})
            usergrades = report.get("usergrades", [])
            if usergrades:
                for item in usergrades[0].get("gradeitems", []):
                    iname = (item.get("itemname") or "").lower()
                    val = parse_numeric_grade(item.get("percentageformatted") or item.get("graderaw") or item.get("gradeformatted"))
                    if val is None:
                        continue
                    if any(k in iname for k in ("register midterm", "midterm", "рк 1", "рк1", "rk1", "rk 1")):
                        rk1 = val
                    elif any(k in iname for k in ("register endterm", "endterm", "рк 2", "рк2", "rk2", "rk 2")):
                        rk2 = val
                    elif any(k in iname for k in ("register final", "final exam", "final", "экзамен", "итоговый")):
                        final_exam = val
        except Exception:
            pass

        # Sensible defaults when only overview grade or partial RK scores exist
        fallback = overview_grade if overview_grade is not None else 0.0
        rk1_val = rk1 if rk1 is not None else fallback
        rk2_val = rk2 if rk2 is not None else fallback
        final_val = final_exam if final_exam is not None else (overview_grade if overview_grade is not None else 70.0)

        semesters[sem].append({
            "id": f"moodle_{cid}",
            "moodleCourseId": cid,
            "name": cname,
            "code": shortname[:16],
            "credits": 5,
            "rk1": rk1_val,
            "rk2": rk2_val,
            "final": final_val,
            "moodleOverviewGrade": overview_grade,
            "syncedFromMoodle": True
        })

    return {
        "ok": True,
        "studentName": fullname,
        "totalCourses": sum(len(v) for v in semesters.values()),
        "semesters": semesters
    }


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-cache, no-store, must-revalidate")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        if self.path == "/api/moodle-sync":
            length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
            try:
                payload = json.loads(body)
                token = (payload.get("token") or "").strip()
                if not token:
                    self._send_json(400, {"ok": False, "error": "Укажите Moodle Web Service Token (Security key)."})
                    return
                result = sync_moodle_grades(token)
                self._send_json(200, result)
            except urllib.error.URLError as e:
                self._send_json(502, {"ok": False, "error": f"Не удалось подключиться к lms.astanait.edu.kz: {e.reason}"})
            except Exception as e:
                self._send_json(400, {"ok": False, "error": str(e)})
        else:
            self._send_json(404, {"ok": False, "error": "Not found"})

    def _send_json(self, status, data):
        encoded = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)


def run_server():
    port = PORT
    socketserver.TCPServer.allow_reuse_address = True
    for _ in range(5):
        try:
            with socketserver.TCPServer(("", port), Handler) as httpd:
                print("==================================================")
                print(f"AITU Grades Server запущен: http://localhost:{port}")
                print(f"Moodle Sync API endpoint:   http://localhost:{port}/api/moodle-sync")
                print("==================================================")
                httpd.serve_forever()
                break
        except OSError as e:
            if e.errno == 48:
                port += 1
            else:
                raise e


if __name__ == "__main__":
    run_server()
