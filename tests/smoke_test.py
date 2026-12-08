#!/usr/bin/env python3
"""Lekkie testy dymne (smoke tests) dla Orclippera bez uruchomionej drukarki."""

import json
import os
os.environ.setdefault("ORCLIPPER_DISABLE_SLICE_CACHE", "1")
import py_compile
import re
import stat
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
SRC_DIR = REPO_ROOT / "src"
sys.path.insert(0, str(SRC_DIR))

# Izolowane środowisko testowe przed importem modułów orclipper
TMP_ENV = tempfile.TemporaryDirectory()
TMP_PATH = Path(TMP_ENV.name)
PROFILES_DIR = TMP_PATH / "profiles"
(PROFILES_DIR / "process").mkdir(parents=True)
(PROFILES_DIR / "filament").mkdir(parents=True)
(PROFILES_DIR / "machine.json").write_text(
    json.dumps({"printable_area": ["0x0", "270x0", "270x270", "0x270"], "curr_bed_type": "Textured PEI Plate"}),
    encoding="utf-8",
)
(PROFILES_DIR / "process" / "standard.json").write_text(
    json.dumps({"name": "0.20mm Standard", "layer_height": "0.2"}),
    encoding="utf-8",
)
(PROFILES_DIR / "filament" / "generic_pla.json").write_text(
    json.dumps({"name": "Generic PLA", "filament_cost": ["20"]}),
    encoding="utf-8",
)

BIN_DIR = TMP_PATH / "bin"
BIN_DIR.mkdir()
MOCK_XVFB = BIN_DIR / "xvfb-run"
MOCK_XVFB.write_text('#!/usr/bin/env sh\nwhile [ "$1" = "-a" ]; do shift; done\nexec "$@"\n', encoding="utf-8")
MOCK_XVFB.chmod(MOCK_XVFB.stat().st_mode | stat.S_IEXEC)

MOCK_ORCA = BIN_DIR / "orca-slicer"
MOCK_ORCA.write_text(
    "#!/usr/bin/env python3\n"
    "import pathlib, sys\n"
    "out = pathlib.Path(sys.argv[sys.argv.index('--outputdir') + 1])\n"
    "out.mkdir(parents=True, exist_ok=True)\n"
    "lines = ['; estimated printing time (normal mode) = 12m 30s', '; total filament used [g] = 4.2', 'T0', 'G28']\n"
    "(out / 'plate_1.gcode').write_text(chr(10).join(lines) + chr(10), encoding='utf-8')\n",
    encoding="utf-8",
)
MOCK_ORCA.chmod(MOCK_ORCA.stat().st_mode | stat.S_IEXEC)

os.environ["PATH"] = f"{BIN_DIR}:{os.environ.get('PATH', '')}"
os.environ["PROFILES_DIR"] = str(PROFILES_DIR)
os.environ["ORCA_SLICER_BIN"] = str(MOCK_ORCA)
os.environ["ORCA_CONFIG_DIR"] = str(TMP_PATH)
os.environ["MOONRAKER_URL"] = ""
os.environ["SPOOLMAN_URL"] = ""
os.environ["FLUIDD_PUBLIC_URL"] = ""
os.environ["SPOOLMAN_PUBLIC_URL"] = ""

from fastapi.testclient import TestClient
from orclipper.main import app
from orclipper.model_utils import scale_stl_file, transform_stl_file


class OrclipperSmokeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = TestClient(app)

    def test_01_python_syntax(self):
        py_files = sorted(SRC_DIR.rglob("*.py")) + sorted((REPO_ROOT / "tests").rglob("*.py"))
        self.assertTrue(len(py_files) >= 10)
        for f in py_files:
            py_compile.compile(str(f), doraise=True)

    def test_02_locales_and_dom_ids(self):
        locale_files = sorted((REPO_ROOT / "locales").glob("*.json"))
        self.assertTrue(len(locale_files) >= 2)
        required_keys = {"btn_slice", "step_1_label", "step_2_label", "step_3_label", "variable_layer_height"}
        for lf in locale_files:
            data = json.loads(lf.read_text(encoding="utf-8"))
            self.assertIsInstance(data, dict)
            missing = required_keys - set(data.keys())
            self.assertFalse(missing, f"Brak kluczy {missing} w {lf.name}")

        html_text = (SRC_DIR / "orclipper" / "templates" / "index.html").read_text(encoding="utf-8")
        js_texts = [p.read_text(encoding="utf-8") for p in (SRC_DIR / "orclipper" / "static" / "js").glob("*.js")]
        combined_sources = html_text + "\n" + "\n".join(js_texts)

        declared_ids = set(re.findall(r"""\bid=["']([^"']+)["']""", combined_sources))
        referenced_ids = set()
        for jt in js_texts:
            referenced_ids.update(re.findall(r"""getElementById\(["']([^"']+)["']\)""", jt))

        missing_ids = referenced_ids - declared_ids
        self.assertFalse(missing_ids, f"Brakujące ID w HTML/JS: {missing_ids}")

    def test_03_stl_scaling(self):
        ascii_stl = (
            "solid tri\n"
            "  facet normal 0 0 1\n"
            "    outer loop\n"
            "      vertex 0 0 0\n"
            "      vertex 10 0 0\n"
            "      vertex 0 10 0\n"
            "    endloop\n"
            "  endfacet\n"
            "endsolid tri\n"
        )
        in_stl = TMP_PATH / "in.stl"
        out_stl = TMP_PATH / "out.stl"
        in_stl.write_text(ascii_stl, encoding="utf-8")
        scale_stl_file(str(in_stl), str(out_stl), 2.0, 2.0, 2.0)
        scaled_txt = out_stl.read_text(encoding="utf-8")
        self.assertIn("vertex 20 0 0", scaled_txt)
        rot_stl = TMP_PATH / "rot.stl"
        transform_stl_file(str(in_stl), str(rot_stl), 1.0, 1.0, 1.0, rx=90, ry=0, rz=0)
        rot_txt = rot_stl.read_text(encoding="utf-8")
        self.assertIn("vertex 0 0 10", rot_txt)

    def test_04_web_and_static_routes(self):
        r = self.client.get("/")
        self.assertEqual(r.status_code, 200)
        self.assertIn("orclipper", r.text)
        self.assertNotIn("__ASSET_V__", r.text)
        self.assertNotIn("__BED_X__", r.text)

        rl = self.client.get("/locales")
        self.assertEqual(rl.status_code, 200)
        langs = rl.json()
        self.assertIn("pl", langs)
        self.assertIn("en", langs)

        self.assertEqual(self.client.get("/locales/pl.json").status_code, 200)
        self.assertEqual(self.client.get("/locales/unknown_lang.json").status_code, 200)
        self.assertEqual(self.client.get("/static/css/style.css").status_code, 200)
        self.assertEqual(self.client.get("/static/js/slicer.js").status_code, 200)
        self.assertEqual(self.client.get("/static/../web.py").status_code, 404)

    def test_05_offline_printer_and_spoolman_endpoints(self):
        self.assertEqual(self.client.get("/api/printer/status").json(), {"enabled": False})
        self.assertEqual(self.client.get("/api/printer/gcodes").json(), {"enabled": False, "files": [], "total_bytes": 0, "total_count": 0})
        self.assertEqual(self.client.get("/api/spoolman/spools").json(), {"enabled": False, "spools": []})
        self.assertEqual(self.client.get("/api/spoolman/filaments").json(), {"enabled": False, "filaments": []})
        self.assertEqual(self.client.get("/api/spoolman/external-filaments").json(), {"enabled": False, "filaments": []})
        self.assertEqual(self.client.get("/api/spoolman/unassigned").json(), {"enabled": False, "spools": []})

        slots_res = self.client.get("/api/slots")
        self.assertEqual(slots_res.status_code, 200)
        self.assertFalse(slots_res.json()["enabled"])
        self.assertEqual(len(slots_res.json()["slots"]), 4)

        pricing_res = self.client.get("/api/pricing")
        self.assertEqual(pricing_res.status_code, 200)
        pdata = pricing_res.json()
        self.assertIn("currency", pdata)
        self.assertIn("electricity_price_kwh", pdata)
        self.assertIn("printer_avg_watts", pdata)
        self.assertEqual(pdata["spool_cost_per_g"], {})

        act_res = self.client.post("/api/printer/action", data={"action": "uninstall_slot", "slot": "2"})
        self.assertEqual(act_res.status_code, 400)
        self.assertEqual(act_res.json()["status"], "moonraker_not_configured")

        st_res = self.client.get("/api/printer/action/status")
        self.assertEqual(st_res.status_code, 200)
        self.assertFalse(st_res.json()["running"])

        pst_res = self.client.get("/api/printer/print/status")
        self.assertEqual(pst_res.status_code, 200)
        self.assertFalse(pst_res.json()["running"])

        h_post = self.client.post("/api/scad/history", data={"name": "test_part", "code": "cube([10,10,10]);"})
        self.assertEqual(h_post.status_code, 200)
        self.assertEqual(h_post.json()["items"][0]["name"], "test_part")
        h_get = self.client.get("/api/scad/history")
        self.assertEqual(h_get.status_code, 200)
        self.assertGreaterEqual(len(h_get.json()["items"]), 1)

        q_add = self.client.post("/api/queue", data={"filename": "demo_plate.gcode", "slot": "2", "est_time": "1h 10m"})
        self.assertEqual(q_add.status_code, 200)
        qid = q_add.json()["item"]["id"]
        q_list = self.client.get("/api/queue")
        self.assertEqual(q_list.status_code, 200)
        self.assertTrue(any(it["id"] == qid for it in q_list.json()["items"]))
        q_del = self.client.delete(f"/api/queue/{qid}")
        self.assertEqual(q_del.status_code, 200)

        sl_st = self.client.get("/api/slice/status/000000000000")
        self.assertEqual(sl_st.status_code, 404)

        pr_res = self.client.get("/api/projects")
        self.assertEqual(pr_res.status_code, 200)
        self.assertIn("items", pr_res.json())

        from orclipper.profiles import fetch_slots_info, render_slot_options
        sample_slots = fetch_slots_info()
        for _k in sample_slots:
            sample_slots[_k]["loaded"] = False
            sample_slots[_k]["unit_price"] = None
        sample_slots[0].update({"loaded": False, "unit_price": 0.08, "remaining_weight": 420, "spool_id": 1})
        sample_slots[1].update({"loaded": True, "unit_price": 0.09, "spool_id": 2})
        sample_slots[3].update({"loaded": False, "unit_price": 0.05, "spool_id": 4})
        html_loaded = render_slot_options(sample_slots)
        self.assertIn("80 zł/kg", html_loaded)
        self.assertIn('data-remaining="420"', html_loaded)
        self.assertIn("50 zł/kg", html_loaded)
        self.assertRegex(html_loaded, r'<option\b(?=[^>]*value="1")(?=[^>]*\bselected\b)')

        sample_slots[1]["loaded"] = False
        html_cheapest = render_slot_options(sample_slots)
        self.assertRegex(html_cheapest, r'<option\b(?=[^>]*value="3")(?=[^>]*\bselected\b)')

    def test_06_slice_endpoint_pipeline(self):
        r_missing = self.client.post(
            "/slice",
            data={"process": "standard.json", "filament": "generic_pla.json"},
        )
        self.assertEqual(r_missing.status_code, 400)
        self.assertEqual(r_missing.json()["status"], "missing_input")

        if os.name == "posix":
            stl_bytes = (
                b"solid t\nfacet normal 0 0 1\nouter loop\n"
                b"vertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\n"
                b"endloop\nendfacet\nendsolid t\n"
            )
            r_ok = self.client.post(
                "/slice",
                data={
                    "process": "standard.json",
                    "filament": "generic_pla.json",
                    "slot": "1",
                    "variable_layer_height": "true",
                    "wall_loops": "4",
                    "infill_density": "40",
                    "infill_pattern": "gyroid",
                },
                files={"file": ("cube.stl", stl_bytes, "application/octet-stream")},
            )
            self.assertEqual(r_ok.status_code, 200, r_ok.text)
            payload = r_ok.json()
            self.assertEqual(payload["status"], "ok")
            self.assertEqual(payload["slot"], 2)
            rg = self.client.get(payload["gcode_url"])
            self.assertEqual(rg.status_code, 200)
            self.assertIn("T1", rg.text)

    def test_07_storage_stages_and_project_job_gc(self):
        import json as _json
        import shutil as _shutil
        from orclipper import config as _cfg
        from orclipper.projects_queue import save_project_recipe
        from orclipper.slicing import _extract_orca_stage

        # 1. Stage tokens should be i18n keys
        self.assertEqual(_extract_orca_stage("overhang, bottom, bothull, unprintability"), "slice_stage_orient")
        self.assertEqual(_extract_orca_stage("Generating tree support"), "slice_stage_support")
        self.assertEqual(_extract_orca_stage("Exporting G-code"), "slice_stage_export")
        self.assertEqual(_extract_orca_stage("random debug line 123"), "")

        # 2. Storage endpoint returns host disk stats
        st_res = self.client.get("/api/system/storage?force=1")
        self.assertEqual(st_res.status_code, 200)
        st_body = st_res.json()
        self.assertIn("orclipper", st_body)
        self.assertIn("level", st_body["orclipper"])
        self.assertIn(st_body["orclipper"]["level"], ("ok", "warn", "crit"))

        # 3. Reference-counted job deletion on project delete
        shared_job = "deadbeef1234"
        job_dir = _cfg.JOBS_DIR / shared_job
        cache_path = _cfg.JOBS_DIR / "slice_cache.json"
        orig_cache = cache_path.read_text(encoding="utf-8") if cache_path.is_file() else None
        pid_a = None
        pid_b = None
        try:
            job_dir.mkdir(parents=True, exist_ok=True)
            (job_dir / "part.gcode").write_text("; test gcode\n", encoding="utf-8")

            pid_a = save_project_recipe("test_ref_a", {"slot": 0}, [], job_id=shared_job)
            pid_b = save_project_recipe("test_ref_b", {"slot": 0}, [], job_id=shared_job)

            cache_obj = _json.loads(orig_cache) if orig_cache else {}
            cache_obj["test_cache_key_ref"] = {
                "job_id": shared_job,
                "project_id": pid_a,
                "plates": [{"index": 1, "file": "part.gcode"}],
            }
            cache_path.write_text(_json.dumps(cache_obj), encoding="utf-8")

            # Deleting first project must keep the shared job and repoint cache to pid_b
            r1 = self.client.delete(f"/api/projects/{pid_a}")
            self.assertEqual(r1.status_code, 200)
            self.assertTrue(job_dir.is_dir(), "Shared job should remain while another project references it")
            after_first = _json.loads(cache_path.read_text(encoding="utf-8"))
            self.assertEqual(after_first["test_cache_key_ref"]["project_id"], pid_b)

            # Deleting last referencing project must remove the job dir and cache entry
            r2 = self.client.delete(f"/api/projects/{pid_b}")
            self.assertEqual(r2.status_code, 200)
            self.assertFalse(job_dir.exists(), "Job directory should be removed once the last referencing project is deleted")
            after_second = _json.loads(cache_path.read_text(encoding="utf-8"))
            self.assertNotIn("test_cache_key_ref", after_second)
        finally:
            _shutil.rmtree(job_dir, ignore_errors=True)
            if orig_cache is None:
                cache_path.unlink(missing_ok=True)
            else:
                cache_path.write_text(orig_cache, encoding="utf-8")

    def test_08_web_push_and_pwa_endpoints(self):
        from orclipper import config as _cfg

        from orclipper.notifications import _is_valid_vapid_subject, _resolve_vapid_subject

        self.assertFalse(_is_valid_vapid_subject("mailto:orclipper@localhost"))
        self.assertTrue(_is_valid_vapid_subject("https://q2o.example.com"))
        self.assertEqual(
            _resolve_vapid_subject("mailto:orclipper@localhost", {"origin": "https://q2o.example.com"}),
            "https://q2o.example.com",
        )

        from orclipper.notifications import _format_event_message

        t_sd, b_sd = _format_event_message("pl", "slice_done", file="part.gcode", dur=" (35s)")
        self.assertIn("Cięcie", t_sd)
        self.assertIn("part.gcode", b_sd)
        t_pe, b_pe = _format_event_message("en", "print_start_error", file="part.gcode", detail=" — timeout")
        self.assertIn("Failed to start print", t_pe)
        self.assertIn("timeout", b_pe)

        m_res = self.client.get("/manifest.json")
        self.assertEqual(m_res.status_code, 200)
        self.assertEqual(m_res.json().get("display"), "standalone")

        sw_res = self.client.get("/sw.js")
        self.assertEqual(sw_res.status_code, 200)
        self.assertIn("showNotification", sw_res.text)

        # Disabled by default
        orig_flag = _cfg.PUSH_ENABLED
        try:
            _cfg.PUSH_ENABLED = False
            st_off = self.client.get("/api/push/status")
            self.assertEqual(st_off.status_code, 200)
            self.assertFalse(st_off.json().get("enabled"))
            fake_ep = "https://push.example.test/sub/smoke123"
            sub_off = self.client.post(
                "/api/push/subscribe",
                json={"endpoint": fake_ep, "keys": {"p256dh": "abc123", "auth": "xyz789"}, "lang": "pl"},
            )
            self.assertEqual(sub_off.status_code, 403)

            # Enabled explicitly
            _cfg.PUSH_ENABLED = True
            st_on = self.client.get("/api/push/status")
            self.assertEqual(st_on.status_code, 200)
            self.assertTrue(st_on.json().get("enabled"))
            sub_res = self.client.post(
                "/api/push/subscribe",
                json={"endpoint": fake_ep, "keys": {"p256dh": "abc123", "auth": "xyz789"}, "lang": "pl"},
            )
            self.assertEqual(sub_res.status_code, 200)
            self.assertGreaterEqual(sub_res.json().get("subscriptions_count", 0), 1)

            unsub_res = self.client.post("/api/push/unsubscribe", json={"endpoint": fake_ep})
            self.assertEqual(unsub_res.status_code, 200)
        finally:
            _cfg.PUSH_ENABLED = orig_flag

    def test_09_push_hooks_for_slicing_and_print_start_error(self):
        from orclipper import config as _cfg, notifications as _notif, printer as _printer, slicing as _slicing

        events = []
        orig_send = _notif.send_push_event_async
        orig_min = _cfg.PUSH_SLICE_MIN_SEC
        orig_task = dict(_printer._PRINT_TASK)
        try:
            _notif.send_push_event_async = lambda event_key, **kw: events.append((event_key, kw))
            _cfg.PUSH_SLICE_MIN_SEC = 20.0

            # Short slice and cached slice should not notify
            _slicing._notify_slice_outcome("part.stl", 200, {"status": "ok", "file": "part.gcode"}, 5.0)
            _slicing._notify_slice_outcome("part.stl", 200, {"status": "ok", "file": "part.gcode", "cached": True}, 45.0)
            self.assertEqual(events, [])

            # Long slice notifies with duration
            _slicing._notify_slice_outcome("part.stl", 200, {"status": "ok", "file": "part.gcode"}, 35.0)
            self.assertEqual(len(events), 1)
            self.assertEqual(events[0][0], "slice_done")
            self.assertEqual(events[0][1]["file"], "part.gcode")
            self.assertIn("35s", events[0][1]["dur"])

            # Slice error extracts suggestion cleanly
            _slicing._notify_slice_outcome(
                "big.stl",
                500,
                {"status": "slice_error", "stderr": "fatal error\n\n[Sugestie]\n• Model nie mieści się na stole"},
                2.0,
            )
            self.assertEqual(events[-1][0], "slice_error")
            self.assertIn("nie mieści się na stole", events[-1][1]["detail"])

            # Background print-start error notifies; success does not
            with _printer._PRINT_TASK_LOCK:
                _printer._PRINT_TASK.update({"task_id": "t_ok", "running": True, "done": False, "file": "ok.gcode"})
            _printer._finish_print_task("t_ok", result={"status": "ok"})
            self.assertEqual(len(events), 2)

            with _printer._PRINT_TASK_LOCK:
                _printer._PRINT_TASK.update({"task_id": "t_err", "running": True, "done": False, "file": "dir/fail.gcode"})
            _printer._finish_print_task("t_err", error="Moonraker HTTP 500")
            self.assertEqual(events[-1][0], "print_start_error")
            self.assertEqual(events[-1][1]["file"], "fail.gcode")
            self.assertIn("Moonraker HTTP 500", events[-1][1]["detail"])
        finally:
            _notif.send_push_event_async = orig_send
            _cfg.PUSH_SLICE_MIN_SEC = orig_min
            with _printer._PRINT_TASK_LOCK:
                _printer._PRINT_TASK.clear()
                _printer._PRINT_TASK.update(orig_task)

    def test_10_gcode_upload_and_gcode_3mf_strip(self):
        import tempfile
        import zipfile
        from orclipper.slicing import _strip_gcode_3mf_to_clean_3mf

        with tempfile.TemporaryDirectory() as td:
            src_ok = Path(td) / "model.gcode.3mf"
            dst_ok = Path(td) / "model.3mf"
            with zipfile.ZipFile(src_ok, "w") as z:
                z.writestr("3D/3dmodel.model", "<model><resources><object id='1'><mesh></mesh></object></resources></model>")
                z.writestr("Metadata/plate_1.gcode", "G28\nM104 S220\n")
            ok, err = _strip_gcode_3mf_to_clean_3mf(str(src_ok), str(dst_ok))
            self.assertTrue(ok, err)
            with zipfile.ZipFile(dst_ok, "r") as z:
                names = z.namelist()
                self.assertIn("3D/3dmodel.model", names)
                self.assertFalse(any(n.startswith("Metadata/") or n.endswith(".gcode") for n in names))

            src_empty = Path(td) / "only_gcode.gcode.3mf"
            dst_empty = Path(td) / "only_gcode.3mf"
            with zipfile.ZipFile(src_empty, "w") as z:
                z.writestr("Metadata/plate_1.gcode", "G28\n")
            ok_empty, _ = _strip_gcode_3mf_to_clean_3mf(str(src_empty), str(dst_empty))
            self.assertFalse(ok_empty)

        sample_gcode = (
            "; printer_model = Qidi Q2 0.4 nozzle\n"
            "; filament_settings_id = SUNLU PETG @User\n"
            "; print_settings_id = 0.20mm Standard @Qidi Q2\n"
            "; estimated printing time (normal mode) = 1h 12m 5s\n"
            "; total filament used [g] = 42.5\n"
            "M104 S250\nM140 S80\nPRINT_START EXTRUDER=2\nG1 X10 Y10 E1\n"
        ).encode("utf-8")
        res = self.client.post(
            "/upload-gcode",
            files={"file": ("ready_part.gcode", sample_gcode, "text/plain")},
            data={"slot": "0"},
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body.get("status"), "ok")
        self.assertTrue(body.get("uploaded_gcode"))
        self.assertEqual(body.get("detected_slot"), 2)
        self.assertEqual(body.get("filament_label"), "SUNLU PETG @User")
        self.assertEqual(body.get("printer_warning"), "")
        g_res = self.client.get(body["gcode_url"])
        self.assertEqual(g_res.status_code, 200)
        self.assertIn("PRINT_START EXTRUDER=2", g_res.text)

    def test_11_scad_codemirror_and_params_assets(self):
        idx = self.client.get("/")
        self.assertEqual(idx.status_code, 200)
        self.assertIn("@codemirror/state", idx.text)
        self.assertIn('id="scadCmHost"', idx.text)
        self.assertIn('id="scadParamsDetails"', idx.text)

        js = self.client.get("/static/js/scad_editor.js")
        self.assertEqual(js.status_code, 200)
        self.assertIn("parseScadParams", js.text)
        self.assertIn("openscadCompletions", js.text)

        tools_js = self.client.get("/static/js/scad_tools.js")
        self.assertEqual(tools_js.status_code, 200)
        self.assertIn("scadToolbar", tools_js.text)
        self.assertIn("copyTextToClipboard", tools_js.text)

    def test_12_push_subscription_category_prefs(self):
        import tempfile
        from orclipper import config as _cfg, notifications as _notif

        orig_enabled = _cfg.PUSH_ENABLED
        orig_deps = _notif._PUSH_DEPS_OK
        orig_webpush = _notif.webpush
        orig_vapid = _notif._ensure_vapid_keys
        orig_resolve = _notif.resolve_data_dir

        delivered = []
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            try:
                _cfg.PUSH_ENABLED = True
                _notif._PUSH_DEPS_OK = True
                _notif.resolve_data_dir = lambda: td_path
                _notif._ensure_vapid_keys = lambda: (str(td_path / "k.pem"), "PUBKEY", "https://example.com")
                _notif.webpush = lambda **kw: delivered.append((kw["subscription_info"]["endpoint"], json.loads(kw["data"])))

                ep = "https://push.example.com/sub-pref-1"
                sub_payload = {
                    "subscription": {"endpoint": ep, "keys": {"p256dh": "k1", "auth": "a1"}},
                    "lang": "pl",
                }
                r1 = self.client.post("/api/push/subscribe", json=sub_payload)
                self.assertEqual(r1.status_code, 200)
                self.assertTrue(all(r1.json()["prefs"].values()))

                # Disable slicing & disk for this device
                r2 = self.client.post("/api/push/prefs", json={"endpoint": ep, "prefs": {"slicing": False, "disk": False}})
                self.assertEqual(r2.status_code, 200)
                self.assertFalse(r2.json()["prefs"]["slicing"])
                self.assertFalse(r2.json()["prefs"]["disk"])
                self.assertTrue(r2.json()["prefs"]["print_status"])

                # Language sync (subscribe without prefs) must preserve saved prefs
                r3 = self.client.post("/api/push/subscribe", json={**sub_payload, "lang": "en"})
                self.assertEqual(r3.status_code, 200)
                self.assertFalse(r3.json()["prefs"]["slicing"])
                self.assertFalse(r3.json()["prefs"]["disk"])

                # Read endpoint returns persisted prefs
                r4 = self.client.post("/api/push/prefs", json={"endpoint": ep})
                self.assertEqual(r4.status_code, 200)
                self.assertTrue(r4.json()["found"])
                self.assertFalse(r4.json()["prefs"]["slicing"])

                # Disabled events are skipped, enabled events & test are delivered
                _notif.send_push_event("slice_done", file="a.gcode", dur=" (30s)")
                _notif.send_push_event("disk_printer", free="100 MB", pct=2)
                self.assertEqual(len(delivered), 0)

                _notif.send_push_event("complete", file="a.gcode", dur=" (10m)")
                _notif.send_push_event("test", target_endpoint=ep)
                self.assertEqual(len(delivered), 2)
                self.assertIn("Print finished", delivered[0][1]["title"])
            finally:
                _cfg.PUSH_ENABLED = orig_enabled
                _notif._PUSH_DEPS_OK = orig_deps
                _notif.webpush = orig_webpush
                _notif._ensure_vapid_keys = orig_vapid
                _notif.resolve_data_dir = orig_resolve

    def test_13_push_progress_in_place_updates(self):
        import tempfile
        from orclipper import config as _cfg, notifications as _notif

        self.assertEqual(_notif._render_progress_bar(50), "[█████░░░░░]")
        self.assertEqual(_notif._render_progress_bar(0), "[░░░░░░░░░░]")
        self.assertEqual(_notif._render_progress_bar(100), "[██████████]")
        self.assertIn("~10m", _notif._format_eta(0.5, 600))
        self.assertEqual(_notif._format_eta(0.01, 600), "")

        # Progress ratio falls back to virtual_sdcard when display_status is 0
        self.assertAlmostEqual(_notif._extract_progress_ratio({"display_status": {"progress": 0}, "virtual_sdcard": {"progress": 0.42}}), 0.42)
        self.assertAlmostEqual(_notif._extract_progress_ratio({"display_status": {"progress": 0.65}, "virtual_sdcard": {"progress": 0.60}}), 0.65)
        self.assertEqual(_notif._get_progress_step(), 10)

        # Initial push at >=1%, then milestone & min-interval throttling
        ok0, b0 = _notif._next_progress_bucket(0, 0, 0.0, 500.0, 10, 120)
        self.assertFalse(ok0)
        ok1, b1 = _notif._next_progress_bucket(2, b0, 0.0, 500.0, 10, 120)
        self.assertTrue(ok1)
        self.assertEqual(b1, 1)
        # Too soon for 10% -> deferred
        ok2, b2 = _notif._next_progress_bucket(12, b1, 500.0, 560.0, 10, 120)
        self.assertFalse(ok2)
        self.assertEqual(b2, 1)
        # After interval -> fires 10%
        ok3, b3 = _notif._next_progress_bucket(12, b2, 500.0, 625.0, 10, 120)
        self.assertTrue(ok3)
        self.assertEqual(b3, 10)
        # Same bucket -> skipped
        ok4, b4 = _notif._next_progress_bucket(19, b3, 625.0, 900.0, 10, 120)
        self.assertFalse(ok4)
        self.assertEqual(b4, 10)
        # 100% is handled by complete event, never progress
        ok5, _ = _notif._next_progress_bucket(100, b4, 625.0, 900.0, 10, 120)
        self.assertFalse(ok5)

        # Delivery honors silent/renotify flags and print_progress pref
        orig_enabled = _cfg.PUSH_ENABLED
        orig_deps = _notif._PUSH_DEPS_OK
        orig_webpush = _notif.webpush
        orig_vapid = _notif._ensure_vapid_keys
        orig_resolve = _notif.resolve_data_dir
        delivered = []
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            try:
                _cfg.PUSH_ENABLED = True
                _notif._PUSH_DEPS_OK = True
                _notif.resolve_data_dir = lambda: td_path
                _notif._ensure_vapid_keys = lambda: (str(td_path / "k.pem"), "PUBKEY", "https://example.com")
                _notif.webpush = lambda **kw: delivered.append(json.loads(kw["data"]))

                ep = "https://push.example.com/sub-prog-1"
                self.client.post(
                    "/api/push/subscribe",
                    json={"subscription": {"endpoint": ep, "keys": {"p256dh": "k", "auth": "a"}}, "lang": "pl"},
                )
                _notif.send_push_event(
                    "progress",
                    tag="orclipper-print",
                    renotify=False,
                    silent=True,
                    file="klips.gcode",
                    pct=50,
                    bar=_notif._render_progress_bar(50),
                    eta=" · ~12m",
                )
                self.assertEqual(len(delivered), 1)
                self.assertEqual(delivered[0]["tag"], "orclipper-print")
                self.assertFalse(delivered[0]["renotify"])
                self.assertTrue(delivered[0]["silent"])
                self.assertIn("[█████░░░░░] 50% · ~12m", delivered[0]["body"])
                sw = self.client.get("/sw.js")
                self.assertEqual(sw.status_code, 200)
                self.assertIn("getNotifications", sw.text)
                self.assertIn("n.close()", sw.text)

                # Disable print_progress -> no further progress pushes
                self.client.post("/api/push/prefs", json={"endpoint": ep, "prefs": {"print_progress": False}})
                _notif.send_push_event("progress", tag="orclipper-print", renotify=False, silent=True, file="klips.gcode", pct=75, bar="[████████░░]", eta="")
                self.assertEqual(len(delivered), 1)
            finally:
                _cfg.PUSH_ENABLED = orig_enabled
                _notif._PUSH_DEPS_OK = orig_deps
                _notif.webpush = orig_webpush
                _notif._ensure_vapid_keys = orig_vapid
                _notif.resolve_data_dir = orig_resolve

    def test_14_delete_active_gcode_returns_409(self):
        from orclipper import printer as _pr

        orig_url = _pr.MOONRAKER_URL
        orig_get = _pr.requests.get
        orig_del = _pr.requests.delete
        deleted_urls = []

        class _FakeResp:
            def __init__(self, ok=True, payload=None):
                self.ok = ok
                self._payload = payload or {}
            def json(self):
                return self._payload
            def raise_for_status(self):
                if not self.ok:
                    raise RuntimeError("HTTP error")

        try:
            _pr.MOONRAKER_URL = "http://moonraker.local"
            _pr.requests.get = lambda url, **kw: _FakeResp(
                True,
                {"result": {"status": {"print_stats": {"state": "printing", "filename": "active_job.gcode"}}}},
            )
            _pr.requests.delete = lambda url, **kw: (deleted_urls.append(url) or _FakeResp(True))

            # Active file -> 409 Conflict, Moonraker DELETE not called
            r_busy = self.client.delete("/api/printer/gcodes?filename=active_job.gcode")
            self.assertEqual(r_busy.status_code, 409)
            self.assertEqual(len(deleted_urls), 0)

            # Different file -> 200 OK, Moonraker DELETE called
            r_ok = self.client.delete("/api/printer/gcodes?filename=other_job.gcode")
            self.assertEqual(r_ok.status_code, 200)
            self.assertEqual(len(deleted_urls), 1)
            self.assertIn("other_job.gcode", deleted_urls[0])
        finally:
            _pr.MOONRAKER_URL = orig_url
            _pr.requests.get = orig_get
            _pr.requests.delete = orig_del

    def test_15_push_prune_other_subscriptions(self):
        import tempfile
        from orclipper import config as _cfg, notifications as _notif

        orig_enabled = _cfg.PUSH_ENABLED
        orig_resolve = _notif.resolve_data_dir
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            try:
                _cfg.PUSH_ENABLED = True
                _notif.resolve_data_dir = lambda: td_path
                for i in range(1, 4):
                    r = self.client.post(
                        "/api/push/subscribe",
                        json={"subscription": {"endpoint": f"https://push.example.com/dev-{i}", "keys": {"p256dh": f"k{i}", "auth": f"a{i}"}}},
                    )
                    self.assertEqual(r.status_code, 200)

                rp = self.client.post("/api/push/prune", json={"keep_endpoint": "https://push.example.com/dev-2"})
                self.assertEqual(rp.status_code, 200)
                self.assertEqual(rp.json()["removed"], 2)
                self.assertEqual(rp.json()["subscriptions_count"], 1)
                subs = _notif._load_subscriptions()
                self.assertEqual([s["endpoint"] for s in subs], ["https://push.example.com/dev-2"])
            finally:
                _cfg.PUSH_ENABLED = orig_enabled
                _notif.resolve_data_dir = orig_resolve

    def test_16_push_device_dedup_and_single_delete(self):
        import tempfile
        from orclipper import config as _cfg, notifications as _notif

        orig_enabled = _cfg.PUSH_ENABLED
        orig_resolve = _notif.resolve_data_dir
        with tempfile.TemporaryDirectory() as td:
            td_path = Path(td)
            try:
                _cfg.PUSH_ENABLED = True
                _notif.resolve_data_dir = lambda: td_path
                # Same device_id rotates endpoint -> old endpoint replaced, prefs preserved
                self.client.post(
                    "/api/push/subscribe",
                    json={
                        "subscription": {"endpoint": "https://push.example.com/ios-old", "keys": {"p256dh": "k1", "auth": "a1"}},
                        "device_id": "iphone-a",
                        "ua": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)",
                        "prefs": {"slicing": False},
                    },
                )
                self.client.post(
                    "/api/push/subscribe",
                    json={
                        "subscription": {"endpoint": "https://push.example.com/ios-new", "keys": {"p256dh": "k2", "auth": "a2"}},
                        "device_id": "iphone-a",
                        "ua": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)",
                    },
                )
                self.client.post(
                    "/api/push/subscribe",
                    json={
                        "subscription": {"endpoint": "https://push.example.com/mac-1", "keys": {"p256dh": "k3", "auth": "a3"}},
                        "device_id": "mac-a",
                        "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130",
                    },
                )
                r_list = self.client.post("/api/push/devices", json={"current_endpoint": "https://push.example.com/ios-new"})
                self.assertEqual(r_list.status_code, 200)
                devs = r_list.json()["devices"]
                self.assertEqual(len(devs), 2)
                cur = next(d for d in devs if d["is_current"])
                other = next(d for d in devs if not d["is_current"])
                self.assertIn("iPhone", cur["label"])

                # Delete only the other device
                r_del = self.client.post("/api/push/devices/delete", json={"id": other["id"]})
                self.assertEqual(r_del.status_code, 200)
                self.assertEqual(r_del.json()["removed"], 1)
                self.assertEqual(r_del.json()["subscriptions_count"], 1)
            finally:
                _cfg.PUSH_ENABLED = orig_enabled
                _notif.resolve_data_dir = orig_resolve


if __name__ == "__main__":
    unittest.main(verbosity=2)
