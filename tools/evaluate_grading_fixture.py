"""Offline worksheet benchmark; no image data, external API, or paid model calls.

Usage:
  python tools/evaluate_grading_fixture.py --fixture tests/fixtures/worksheet_fraction_synthetic.json --predictions output.json

Predictions may be {"questions":[...]}, or an AutoGrade job with {"result":{"questions":[...]}}.
This is a *replay* metric, not a claim about OCR accuracy on the private photo.
"""
import argparse
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from math_verification import arithmetic_value, numeric_value


def normalized_number(value):
    value = str(value or "").strip().replace("（", "(").replace("）", ")")
    value = re.sub(r"\s+", "", value)
    return re.sub(r"(?<=\d)\.(?=\()", "", value)


def numeric_answer(text):
    """Compare numeric values only when the *whole* answer can be parsed.

    Do not silently take the first number in explanations or mixed answers.
    """
    if not isinstance(text, str):
        return None
    value = text.strip()
    value = re.sub(r"^(?:答案[：:]|答[：:]|=|＝)\s*", "", value)
    value = re.sub(r"\s*(?:万件|棵|人|瓶|小时|MB|mb)\s*$", "", value)
    return numeric_value(value)


def validate_fixture(fixture):
    if fixture.get("schema_version") != 1 or not isinstance(fixture.get("questions"), list):
        raise ValueError("不支持的基准数据格式")
    seen = set()
    for q in fixture["questions"]:
        ident = normalized_number(q["number"])
        if not ident or ident in seen:
            raise ValueError("基准题号重复或为空: " + ident)
        seen.add(ident)
        calculated = arithmetic_value(q["expression"])
        expected = numeric_value(q["expected_answer"])
        if calculated is None or expected is None or calculated != expected:
            raise ValueError("基准数学答案尚未通过独立复算: " + ident)
        if q["student_status"] not in ("correct", "incorrect", "blank", "review_required"):
            raise ValueError("学生判定标签无效: " + ident)
    return fixture


def compare(fixture, prediction):
    validate_fixture(fixture)
    if isinstance(prediction.get("result"), dict):
        prediction = prediction["result"]
    if not isinstance(prediction.get("questions"), list):
        raise ValueError("预测必须包含 questions 数组")

    expected = {normalized_number(q["number"]): q for q in fixture["questions"]}
    observed = {}
    duplicate = []
    unexpected = []
    for q in prediction["questions"]:
        if not isinstance(q, dict):
            raise ValueError("预测数组包含非题目对象")
        number = normalized_number(q.get("number"))
        if number not in expected:
            unexpected.append(number)
        elif number in observed:
            duplicate.append(number)
        else:
            observed[number] = q
    missing = [ident for ident in expected if ident not in observed]
    reference_pass = []
    reference_fail = []
    reference_unparseable = []
    verdict_pass = []
    verdict_fail = []
    review_required = []

    for number, gold in expected.items():
        pred = observed.get(number)
        if gold["student_status"] == "review_required":
            review_required.append(number)
        if pred is None:
            continue
        actual = numeric_answer(pred.get("expected_answer"))
        answer = numeric_value(gold["expected_answer"])
        if actual is None:
            reference_unparseable.append(number)
        elif actual == answer:
            reference_pass.append(number)
        else:
            reference_fail.append(number)
        if gold["student_status"] != "review_required":
            if pred.get("status") == gold["student_status"]:
                verdict_pass.append(number)
            else:
                verdict_fail.append(number)
    def fraction(numerator, denominator):
        return round(numerator / denominator, 4) if denominator else None
    return {
        "fixture_id": fixture.get("fixture_id"),
        "gold_question_count": len(expected),
        "prediction_question_count": len(prediction["questions"]),
        "matched_question_count": len(observed),
        "question_recall": fraction(len(observed), len(expected)),
        "missing_questions": missing,
        "duplicate_questions": duplicate,
        "unexpected_questions": unexpected,
        "reference_accuracy_on_matched_parseable": fraction(
            len(reference_pass), len(reference_pass) + len(reference_fail)),
        "reference_mismatches": reference_fail,
        "reference_unparseable": reference_unparseable,
        "verdict_accuracy_on_labeled_matched": fraction(
            len(verdict_pass), len(verdict_pass) + len(verdict_fail)),
        "verdict_mismatches": verdict_fail,
        "manual_review_questions": review_required,
        "all_reference_answers_checked": len(reference_pass) == len(expected),
        "fully_matched": not missing and not duplicate and not unexpected,
    }


def main():
    parser = argparse.ArgumentParser(description="Evaluate saved AutoGrade output without API calls")
    parser.add_argument("--fixture", required=True, type=Path)
    parser.add_argument("--predictions", required=True, type=Path)
    args = parser.parse_args()
    fixture = json.loads(args.fixture.read_text(encoding="utf-8"))
    prediction = json.loads(args.predictions.read_text(encoding="utf-8"))
    report = compare(fixture, prediction)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["fully_matched"] and report["all_reference_answers_checked"] and not report["verdict_mismatches"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
