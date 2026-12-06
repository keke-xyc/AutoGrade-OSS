"""Synthetic model-output replay against a generated worksheet."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from sys import path as sys_path

ROOT = Path(__file__).resolve().parents[1]
sys_path.insert(0, str(ROOT / "tools"))
from evaluate_grading_fixture import compare, validate_fixture, normalized_number, numeric_answer


class WorksheetBenchmarkTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = json.loads((ROOT / "tests/fixtures/worksheet_fraction_synthetic.json").read_text(encoding="utf-8"))
        validate_fixture(cls.fixture)

    def sample_predictions(self):
        return {"questions": [
            {"number": q["number"], "expected_answer": q["expected_answer"],
             "status": "uncertain" if q["student_status"] == "review_required" else q["student_status"]}
            for q in self.fixture["questions"]
        ]}

    def test_all_15_reference_answers_are_independently_verified(self):
        self.assertEqual(len(self.fixture["questions"]), 15)
        self.assertEqual(len([q for q in self.fixture["questions"] if q["student_status"] == "review_required"]), 2)

    def test_perfect_replay(self):
        result = compare(self.fixture, self.sample_predictions())
        self.assertEqual(result["question_recall"], 1)
        self.assertEqual(result["reference_accuracy_on_matched_parseable"], 1)
        self.assertEqual(result["verdict_accuracy_on_labeled_matched"], 1)
        self.assertTrue(result["fully_matched"])
        self.assertTrue(result["all_reference_answers_checked"])
        self.assertEqual(result["manual_review_questions"], ["21(1)", "21(2)"])

    def test_documented_script_runs_without_pythonpath(self):
        env = {**os.environ, "PYTHONIOENCODING": "utf-8"}
        env.pop("PYTHONPATH", None)
        with tempfile.TemporaryDirectory() as directory:
            predictions = Path(directory) / "predictions.json"
            predictions.write_text(json.dumps(self.sample_predictions()), encoding="utf-8")
            result = subprocess.run([
                sys.executable, str(ROOT / "tools/evaluate_grading_fixture.py"),
                "--fixture", str(ROOT / "tests/fixtures/worksheet_fraction_synthetic.json"),
                "--predictions", str(predictions)],
                cwd=directory, env=env, capture_output=True, encoding="utf-8", timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(json.loads(result.stdout)["fully_matched"])

    def test_missing_one_subquestion_is_detected(self):
        prediction = self.sample_predictions()
        prediction["questions"] = [q for q in prediction["questions"] if q["number"] != "21(2)"]
        result = compare(self.fixture, prediction)
        self.assertEqual(result["missing_questions"], ["21(2)"])
        self.assertLess(result["question_recall"], 1)
        self.assertFalse(result["fully_matched"])

    def test_merged_question_21_is_not_mistaken_for_two_subquestions(self):
        prediction = self.sample_predictions()
        prediction["questions"] = [q for q in prediction["questions"] if q["number"] not in ("21(1)", "21(2)")]
        prediction["questions"].append({"number": "21", "expected_answer": "6/5;5/6", "status": "correct"})
        result = compare(self.fixture, prediction)
        self.assertEqual(set(result["missing_questions"]), {"21(1)", "21(2)"})
        self.assertIn("21", result["unexpected_questions"])

    def test_wrong_fraction_reference_and_verdict_are_reported_separately(self):
        prediction = self.sample_predictions()
        q = next(item for item in prediction["questions"] if item["number"] == "19(6)")
        q["expected_answer"] = "1/16"
        q["status"] = "correct"
        report = compare(self.fixture, prediction)
        self.assertEqual(report["reference_mismatches"], ["19(6)"])
        self.assertEqual(report["verdict_mismatches"], ["19(6)"])

    def test_unparseable_reference_does_not_count_as_correct(self):
        prediction = self.sample_predictions()
        next(q for q in prediction["questions"] if q["number"] == "22")["expected_answer"] = "应考虑图形，约3000人"
        report = compare(self.fixture, prediction)
        self.assertIn("22", report["reference_unparseable"])
        self.assertFalse(report["all_reference_answers_checked"])

    def test_numeric_equivalence(self):
        self.assertEqual(numeric_answer("6又2/3"), numeric_answer("20/3"))
        self.assertEqual(numeric_answer("5/6小时"), numeric_answer("10/12"))
        self.assertIsNone(numeric_answer("答案：可能是 3000 或 300"))
        self.assertEqual(normalized_number("21（2）"), "21(2)")

    def test_duplicate_and_unknown_items_are_detected(self):
        prediction = self.sample_predictions()
        prediction["questions"].append(prediction["questions"][0].copy())
        prediction["questions"].append({"number": "26", "expected_answer": "3", "status": "correct"})
        result = compare(self.fixture, prediction)
        self.assertIn("19(1)", result["duplicate_questions"])
        self.assertIn("26", result["unexpected_questions"])


if __name__ == "__main__":
    unittest.main()
