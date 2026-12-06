"""Non-billable regression corpus; no original student photos are bundled."""
import copy
import unittest
from fractions import Fraction

from math_verification import (
    arithmetic_value,
    compare_blank_relation,
    evaluate_check,
    numeric_value,
    numeric_with_unit,
    parse_quantity,
    parse_remainder_answer,
    plain_numeric_answer,
    quantities_compare,
    solve_linear_equation,
    verify_draft,
    verify_text_verdict,
)


def question(number, expression, student, expected, status="incorrect"):
    return {
        "page": 1, "number": number, "question": expression,
        "student_answer": student, "expected_answer": expected, "status": status,
        "explanation": "模型原有理由", "warning_indices": []
    }


class ExactMathTests(unittest.TestCase):
    def test_worksheet_fraction_exercises(self):
        # Transcribed examples, not an assertion about unreadable handwriting.
        examples = [
            ("1/11×(1/6+3/4)÷4/5", Fraction(5, 48)),
            ("3/8÷9/13", Fraction(13, 24)),
            ("1/6÷8又1/3", Fraction(1, 50)),
            (r"\frac{1}{11}\times(\frac{1}{6}+\frac{3}{4})\div\frac{4}{5}", Fraction(5, 48)),
            ("1/2÷3/4", Fraction(2, 3)),
        ]
        for expression, answer in examples:
            with self.subTest(expression=expression):
                self.assertEqual(arithmetic_value(expression), answer)

    def test_mixed_numbers_are_additive(self):
        self.assertEqual(numeric_value("8又1/3"), Fraction(25, 3))
        self.assertEqual(numeric_value(r"8\frac{1}{3}"), Fraction(25, 3))
        self.assertEqual(numeric_value("6又2/3"), Fraction(20, 3))
        self.assertEqual(numeric_value("0.125"), Fraction(1, 8))

    def test_model_reference_answer_conflict_flags_review(self):
        item = question("19(6)", "1/11×(1/6+3/4)÷4/5", "1/16", "1/16", "correct")
        result = verify_draft({"questions": [item], "warnings": []})
        self.assertEqual(result["questions"][0]["status"], "uncertain")
        self.assertEqual(result["questions"][0]["expected_answer"], "1/16")
        self.assertEqual(result["questions"][0]["warning_indices"], [0])
        self.assertIn("模型参考答案", result["warnings"][0])

    def test_conflicting_model_verdict_is_never_autocorrected(self):
        correct_student = question("19(6)", "1/11×(1/6+3/4)÷4/5", "5/48", "5/48", "incorrect")
        out = verify_draft({"questions": [correct_student], "warnings": []})
        self.assertEqual(out["questions"][0]["status"], "uncertain")
        self.assertEqual(out["questions"][0]["student_answer"], "5/48")

    def test_empty_student_answer_never_marks_arithmetic_correct(self):
        for status in ("correct", "incorrect"):
            with self.subTest(status=status):
                q = question("19(1)", "2+3", "", "5", status)
                out = verify_draft({"questions": [q], "warnings": []})
                self.assertEqual(out["questions"][0]["status"], "uncertain")
                self.assertIn("没有提取到学生答案", out["questions"][0]["explanation"])

    def test_blank_versus_visible_writing(self):
        q = question("19(1)", "2+3", "4（有涂改）", "5", "blank")
        out = verify_draft({"questions": [q], "warnings": []})
        self.assertEqual(out["questions"][0]["status"], "uncertain")
        truly_empty = question("19(2)", "2+3", "未作答", "5", "blank")
        verify_draft({"questions": [truly_empty]})
        self.assertEqual(truly_empty["status"], "blank")

    def test_explicit_two_subquestions_in_one_record_requires_review(self):
        q = question("21", "（1）每小时分拣多少件？（2）分拣1万件需要几小时？", "1.2；5/6", "1.2；5/6", "correct")
        out = verify_draft({"questions": [q], "warnings": []}, page=3)
        self.assertEqual(q["status"], "uncertain")
        self.assertIn("多个独立小问", out["warnings"][0])
        self.assertTrue(out["warnings"][0].startswith("第3页"))

    def test_arithmetic_parentheses_are_not_subquestion_markers(self):
        for expression, answer in [("(3)+(4)", "7"), ("(1)+(2)", "3")]:
            with self.subTest(expression=expression):
                q = question("1", expression, answer, answer, "correct")
                before = copy.deepcopy(q)
                result = verify_draft({"questions": [q]})
                self.assertEqual(q, before)
                self.assertEqual(result["warnings"], [])

    def test_text_verdict_uses_same_independent_check(self):
        q = question("19(6)", "1/11×(1/6+3/4)÷4/5", "1/16", "旧答案", "uncertain")
        q["page"] = 3
        verdict = {"status": "correct", "expected_answer": "1/16",
                   "explanation": "模型判断", "knowledge_point": "分数"}
        result = verify_text_verdict(q, verdict)
        self.assertEqual(result["status"], "uncertain")
        self.assertEqual(result["expected_answer"], "1/16")
        self.assertIn("独立分数计算", result["explanation"])
        self.assertEqual(q["status"], "uncertain")
        self.assertEqual(q["expected_answer"], "旧答案")

    def test_plain_text_judgment_unchanged_for_nonnumeric_questions(self):
        q = question("25", "据统计需要多少瓶？", "160瓶", "旧答案")
        verdict = {"status": "correct", "expected_answer": "160瓶",
                   "explanation": "符合数量关系", "knowledge_point": "应用题"}
        self.assertEqual(verify_text_verdict(q, verdict), verdict)

    def test_coherent_grade_unchanged(self):
        items = [
            question("19(6)", "1/11×(1/6+3/4)÷4/5", "1/16", "5/48", "incorrect"),
            question("19(1)", "1/2÷3/4", "2/3", "2/3", "correct")
        ]
        source = copy.deepcopy(items)
        out = verify_draft({"questions": items, "warnings": []})
        self.assertEqual(out["questions"], source)
        self.assertFalse(out["warnings"])

    def test_numeric_blank_mismatch_flags_review(self):
        item = question("1", "2+3", "5", "5", "blank")
        self.assertEqual(verify_draft({"questions": [item]})["questions"][0]["status"], "uncertain")

    def test_limit_to_unambiguous_arithmetic(self):
        for expression in [
            "72人占总人数的3/125，求总人数", "分拣1万件需要多少小时",
            "1/2/3", "1 / 2 / 3", "2(1/3)", "2**100",
            "1+__import__('os').system('true')", "如图求阴影面积"
        ]:
            with self.subTest(expression=expression):
                self.assertIsNone(arithmetic_value(expression))

    def test_preserves_existing_warnings_and_caps_length(self):
        item = question("19(6)", "1/11×(1/6+3/4)÷4/5", "5/48", "1/16", "correct")
        out = verify_draft({"questions": [item], "warnings": ["原有疑问"] * 20})
        self.assertEqual(len(out["warnings"]), 20)
        self.assertEqual(item["status"], "uncertain")

    def test_no_fabricated_decisions_on_unparseable_work(self):
        item = question("21", "分拣4/5万件用2/3小时，求分拣1万件用时", "5/6小时", "5/6小时", "correct")
        before = copy.deepcopy(item)
        self.assertEqual(verify_draft({"questions": [item]})["questions"][0], before)

    def test_arithmetic_strips_inline_and_display_latex_delimiters(self):
        from fractions import Fraction
        for expr in (
            r"计算：\(\frac{1}{2}+\frac{1}{3}\)",
            r"\(\frac{1}{2}+\frac{1}{3}\)=",
            r"\[\frac{1}{2}+\frac{1}{3}\]",
            r"$\frac{1}{2}+\frac{1}{3}$=",
            r"\dfrac{1+2}{4}+\tfrac{1}{4}",
            "12 ÷ [3 × (2 + 1)]",
            "25% + 1/4",
        ):
            with self.subTest(expr=expr):
                self.assertIsNotNone(arithmetic_value(expr))
        self.assertEqual(arithmetic_value("12 ÷ [3 × (2 + 1)]"), Fraction(4, 3))
        self.assertEqual(arithmetic_value("25% + 1/4"), Fraction(1, 2))
        self.assertEqual(arithmetic_value(r"$\frac{1}{2}+\frac{1}{3}$="), Fraction(5, 6))

    def test_space_separated_mixed_number_is_not_concatenated(self):
        self.assertEqual(numeric_value("8 1/3"), Fraction(25, 3))
        self.assertEqual(numeric_value("1 1/2"), Fraction(3, 2))
        self.assertEqual(arithmetic_value("1/6 ÷ 8 1/3"), Fraction(1, 50))

    def test_numeric_with_unit_parses_units_and_rejects_approximations(self):
        self.assertEqual(numeric_with_unit("60本"), Fraction(60))
        self.assertEqual(numeric_with_unit("27声"), Fraction(27))
        self.assertEqual(numeric_with_unit("答案：5/6小时"), Fraction(5, 6))
        self.assertEqual(numeric_with_unit("x = 15"), Fraction(15))
        self.assertIsNone(numeric_with_unit("约3.14米"))
        self.assertIsNone(numeric_with_unit("答案：可能是 3000 或 300"))

    def test_sympy_linear_equation_solver_and_safety_guards(self):
        self.assertEqual(solve_linear_equation("解方程：3x + 5 = 20"), ("x", Fraction(5)))
        self.assertEqual(solve_linear_equation("2(x - 1) = 10"), ("x", Fraction(6)))
        self.assertEqual(solve_linear_equation(r"\frac{2}{3}x - \frac{1}{2} = \frac{5}{6}"), ("x", Fraction(2)))
        self.assertEqual(solve_linear_equation("解比例：x : 4 = 3 : 2"), ("x", Fraction(6)))
        self.assertEqual(solve_linear_equation("3 : x = 6 : 4"), ("x", Fraction(2)))
        for rejected in ("x * x = 4", "x + y = 5", "2 + 3 = 5", "1 / x = 0", "__import__('os') = 1"):
            with self.subTest(rejected=rejected):
                self.assertIsNone(solve_linear_equation(rejected))

    def test_sympy_evaluate_check_supports_expressions_and_systems(self):
        self.assertEqual(evaluate_check({"expr": "(36 - 6) / 2"}), Fraction(15))
        self.assertEqual(evaluate_check({"equation": "2*x + 6 = 36", "solve_for": "x", "answer_expr": "x"}), Fraction(15))
        self.assertEqual(
            evaluate_check({"equations": ["x + y = 10", "2*x + 4*y = 32"], "answer_expr": "y"}),
            Fraction(6),
        )
        self.assertIsNone(evaluate_check({"equation": "x*y = 6", "answer_expr": "x"}))
        self.assertIsNone(evaluate_check({"expr": "__import__('os').system('echo 1')"}))

    def test_verify_draft_flags_equation_and_plain_numeric_contradictions(self):
        eq_bad = question("3", "解方程：3x + 5 = 20", "x = 6", "x = 6", "correct")
        out = verify_draft({"questions": [eq_bad], "warnings": []})
        self.assertEqual(out["questions"][0]["status"], "uncertain")
        self.assertIn("独立方程求解不一致", out["questions"][0]["explanation"])

        word_contradiction = question("4", "求总人数", "240", "240", "incorrect")
        out2 = verify_draft({"questions": [word_contradiction], "warnings": []})
        self.assertEqual(out2["questions"][0]["status"], "uncertain")
        self.assertIn("与参考答案相等", out2["questions"][0]["explanation"])

    def test_decimal_fraction_precedence_prefixes_exponents_braces_and_commas(self):
        # Decimal fraction must stay grouped when preceded by explicit division (6 ÷ (1.5/3) = 12, not 4/3).
        self.assertEqual(arithmetic_value("6 ÷ 1.5/3"), Fraction(12))
        self.assertEqual(arithmetic_value("6 ÷ 0.5/2"), Fraction(24))
        # Item number before verb prefix and mixed number with 又 + \frac
        self.assertEqual(arithmetic_value("(1) 计算：1/2 + 1/3"), Fraction(5, 6))
        self.assertEqual(arithmetic_value(r"计算：(2) 8又\frac{1}{3} - \frac{1}{3}"), Fraction(8))
        # Curly braces, thousands commas, and bounded exponents
        self.assertEqual(arithmetic_value("12 ÷ {2 × [1 + (3 - 1)]}"), Fraction(2))
        self.assertEqual(arithmetic_value("1,200 + 3,450"), Fraction(4650))
        self.assertEqual(arithmetic_value("4² + 3³"), Fraction(43))
        self.assertEqual(arithmetic_value(r"(\frac{1}{2})^{3} + \frac{7}{8}"), Fraction(1))
        # Safety bounds still enforced: large exponents and comma-separated lists rejected
        self.assertIsNone(arithmetic_value("2^10"))
        self.assertIsNone(numeric_value("1,2"))
        self.assertIsNone(numeric_value("1, 200"))

    def test_single_blank_linear_equations(self):
        self.assertEqual(solve_linear_equation("() ÷ 4 = 3/4"), ("x", Fraction(3)))
        self.assertEqual(solve_linear_equation("（  ）× 3 = 18"), ("x", Fraction(6)))
        self.assertEqual(solve_linear_equation("12 + □ = 20"), ("x", Fraction(8)))
        self.assertEqual(solve_linear_equation("____ - 5 = 12"), ("x", Fraction(17)))
        # Multiple blanks cannot be uniquely solved
        self.assertIsNone(solve_linear_equation("() + () = 10"))

    def test_dimension_aware_quantities_and_word_problem_verification(self):
        # Unit conversion within same physical dimension
        self.assertTrue(quantities_compare("1.2千米", "1200米"))
        self.assertTrue(quantities_compare(r"\(5\text{cm}\)", "0.05m"))
        self.assertTrue(quantities_compare("30分钟", "0.5小时"))
        self.assertTrue(quantities_compare("1.2万件", "12000件"))
        self.assertFalse(quantities_compare("5米", "5厘米"))
        self.assertFalse(quantities_compare("12平方米", "12米"))
        self.assertFalse(quantities_compare("12人", "15人"))
        self.assertTrue(quantities_compare("12人", "12人"))
        # Conservative None when one side is unitless, discrete synonyms differ, or ambiguous "分" vs time
        self.assertIsNone(quantities_compare("15", "15人"))
        self.assertIsNone(quantities_compare("15人", "15名"))
        self.assertIsNone(quantities_compare("15分", "900秒"))
        self.assertEqual(numeric_with_unit(r"\(12\text{米}\)"), Fraction(12))
        self.assertIsNotNone(parse_quantity(r"10\,\mathrm{cm}^2"))

        # verify_draft catches unit-aware contradictions in word problems
        wrong_unit = question("5", "操场长多少？", "5厘米", "5米", "correct")
        self.assertEqual(verify_draft({"questions": [wrong_unit]})["questions"][0]["status"], "uncertain")

        equiv_unit = question("6", "这段路长多少？", "1200米", "1.2千米", "incorrect")
        self.assertEqual(verify_draft({"questions": [equiv_unit]})["questions"][0]["status"], "uncertain")

        same_classifier_diff = question("7", "求女生人数", "12人", "15人", "correct")
        self.assertEqual(verify_draft({"questions": [same_classifier_diff]})["questions"][0]["status"], "uncertain")

        # Missing unit deduction by teacher/model stays respected (not flagged)
        missing_unit = question("8", "求女生人数", "15", "15人", "incorrect")
        self.assertEqual(verify_draft({"questions": [missing_unit]})["questions"][0]["status"], "incorrect")

    def test_single_literals_latex_blanks_proportions_compound_units_and_shells(self):
        # Single fractions, mixed numbers, and percentages are NOT arithmetic exercises.
        for literal in (r"\frac{3}{4}", r"$8\frac{1}{3}$", "8又1/3", "8 1/3", "75%", "3/4", "(3/4)", r"-\frac{3}{4}"):
            with self.subTest(literal=literal):
                self.assertIsNone(arithmetic_value(literal))
        reciprocal = question("1", r"\frac{3}{4}", r"\frac{4}{3}", r"\frac{4}{3}", "correct")
        verify_draft({"questions": [reciprocal], "warnings": []})
        self.assertEqual(reciprocal["status"], "correct")

        # LaTeX fraction single-blank equations and single-sided proportions.
        self.assertEqual(solve_linear_equation(r"() + \frac{1}{2} = 1"), ("x", Fraction(1, 2)))
        self.assertEqual(solve_linear_equation(r"\frac{()}{12} = \frac{3}{4}"), ("x", Fraction(9)))
        self.assertEqual(solve_linear_equation(r"□ × \frac{2}{3} = 4"), ("x", Fraction(6)))
        self.assertEqual(solve_linear_equation(r"x : 4 = \frac{3}{2}"), ("x", Fraction(6)))
        self.assertEqual(solve_linear_equation("x : 12 = 0.25"), ("x", Fraction(3)))
        self.assertEqual(solve_linear_equation(r"\frac{x}{4} = 3 : 2"), ("x", Fraction(6)))
        self.assertIsNone(solve_linear_equation("1 : 2 : 3 = x"))

        # Chinese equation shell "解：" and shelled pure arithmetic answers including zero.
        self.assertEqual(numeric_with_unit("解：x = 15"), Fraction(15))
        zero_q = question("2", "5 - 5", "答案：0。", "答案：1。", "correct")
        verify_draft({"questions": [zero_q], "warnings": []})
        self.assertEqual(zero_q["status"], "uncertain")

        # Descending same-dimension compound units; keep bare "分" conservative.
        self.assertTrue(quantities_compare("1小时30分", "90分钟"))
        self.assertTrue(quantities_compare("1小时30分", "1.5小时"))
        self.assertTrue(quantities_compare("15分30秒", "930秒"))
        self.assertTrue(quantities_compare("2米50厘米", "2.5米"))
        self.assertTrue(quantities_compare("3元5角", "3.5元"))
        self.assertTrue(quantities_compare("3元5角2分", "3.52元"))
        self.assertTrue(quantities_compare("2千克500克", "2.5千克"))
        self.assertFalse(quantities_compare("1小时30分", "100分钟"))
        self.assertIsNone(parse_quantity("50厘米2米"))
        self.assertIsNone(parse_quantity("2米3米"))
        self.assertIsNone(parse_quantity("1米2小时"))
        self.assertIsNone(quantities_compare("15分", "900秒"))

    def test_item_prefixes_mixed_symbolic_single_literals_approx_units_remainder_and_compare(self):
        # 1. Item index prefixes must not merge into fake decimals; real decimals & space-separated digits behave safely.
        self.assertEqual(arithmetic_value("1. 2+3"), Fraction(5))
        self.assertEqual(arithmetic_value("1、2+3"), Fraction(5))
        self.assertEqual(arithmetic_value("① 3/4+1/6"), Fraction(11, 12))
        self.assertEqual(arithmetic_value("1.5+2"), Fraction(7, 2))
        self.assertEqual(solve_linear_equation("1. 2x + 3 = 7"), ("x", Fraction(2)))
        self.assertIsNone(arithmetic_value("12 34 + 5"))
        self.assertIsNone(arithmetic_value("2 + 1. 3"))

        # 2. Symbolic product 3\frac{x}{4} is multiplication, NOT mixed-number addition 3 + x/4.
        self.assertEqual(solve_linear_equation(r"3\frac{x}{4} = 6"), ("x", Fraction(8)))
        self.assertEqual(solve_linear_equation(r"2\frac{x}{3} = 2"), ("x", Fraction(3)))
        self.assertEqual(evaluate_check({"equation": r"3\frac{x}{4} = 6", "solve_for": "x"}), Fraction(8))
        # Numeric mixed number 8\frac{1}{3} remains additive.
        self.assertEqual(solve_linear_equation(r"x + 8\frac{1}{3} = 10"), ("x", Fraction(5, 3)))

        # 3. Exponent precedence on fractions and single-literal enforcement against unevaluated/algebraic answers.
        self.assertEqual(arithmetic_value("3/4^2"), Fraction(3, 16))
        self.assertEqual(arithmetic_value("(3/4)^2"), Fraction(9, 16))
        self.assertIsNone(parse_quantity("20-3m"))
        self.assertIsNone(quantities_compare("17m", "20-3m"))
        self.assertIsNone(quantities_compare("95t", "100-5t"))
        self.assertIsNone(plain_numeric_answer("2+3"))
        self.assertIsNone(numeric_with_unit("2+3米"))
        alg_q = question("3", "用字母表示剩余长度", "17m", "20-3m", "incorrect")
        verify_draft({"questions": [alg_q], "warnings": []})
        self.assertEqual(alg_q["status"], "incorrect", "algebraic expression 20-3m must not equate to 17m")
        copy_q = question("4", "2+3", "2+3", "5", "incorrect")
        verify_draft({"questions": [copy_q], "warnings": []})
        self.assertEqual(copy_q["status"], "incorrect", "unsimplified copied expression 2+3 must not equate to 5")

        # 4. Approximate/rounding explanation prevents false conflicts on arithmetic & equation checks.
        approx_q = {**question("5", "10 ÷ 3", "3.33", "3.33", "correct"), "explanation": "竖式计算得数保留两位小数为3.33"}
        verify_draft({"questions": [approx_q], "warnings": []})
        self.assertEqual(approx_q["status"], "correct")

        # 5. LaTeX area/volume/angle units, compound area, and leading-zero time.
        self.assertTrue(quantities_compare(r"10\,\mathrm{cm}^{2}", "10平方厘米"))
        self.assertTrue(quantities_compare(r"5\mathrm{hm}^{2}", "50000平方米"))
        self.assertTrue(quantities_compare(r"30^\circ", "30度"))
        self.assertTrue(quantities_compare("2平方米50平方分米", "2.5平方米"))
        self.assertTrue(quantities_compare("1公顷2000平方米", "12000平方米"))
        self.assertTrue(quantities_compare("1小时05分", "65分钟"))
        self.assertTrue(quantities_compare("2时08分", "128分钟"))

        # 6. Remainder division & comparison blanks.
        self.assertEqual(parse_remainder_answer("3……2"), (3, 2))
        self.assertEqual(parse_remainder_answer("商3余2"), (3, 2))
        rem_ok = question("6", "竖式计算：17÷5", "3……2", "3……2", "correct")
        verify_draft({"questions": [rem_ok], "warnings": []})
        self.assertEqual(rem_ok["status"], "correct")
        rem_bad = question("7", "17÷5", "2……7", "3……2", "correct")
        verify_draft({"questions": [rem_bad], "warnings": []})
        self.assertEqual(rem_bad["status"], "uncertain")
        rem_ref_bad = question("8", "17÷5", "3……2", "3……1", "incorrect")
        verify_draft({"questions": [rem_ref_bad], "warnings": []})
        self.assertEqual(rem_ref_bad["status"], "uncertain")
        # Exact division (remainder == 0): "3……0" is non-standard; marking student incorrect must stay incorrect,
        # while marking student correct or putting "3……0" as expected_answer must flag uncertain.
        exact_rem_wrong = question("8b", "15÷5", "3……0", "3", "incorrect")
        verify_draft({"questions": [exact_rem_wrong], "warnings": []})
        self.assertEqual(exact_rem_wrong["status"], "incorrect")
        exact_rem_ok = question("8c", "15÷5", "3……0", "3", "correct")
        verify_draft({"questions": [exact_rem_ok], "warnings": []})
        self.assertEqual(exact_rem_ok["status"], "uncertain")
        exact_rem_exp = question("8d", "15÷5", "3", "3……0", "incorrect")
        verify_draft({"questions": [exact_rem_exp], "warnings": []})
        self.assertEqual(exact_rem_exp["status"], "uncertain")

        self.assertEqual(compare_blank_relation("3/4 ○ 2/3"), ">")
        self.assertEqual(compare_blank_relation("1.2千米 ○ 1200米"), "=")
        self.assertEqual(compare_blank_relation("3 + 2 □ 6"), "<")
        cmp_bad = question("9", "比大小：3/4 ○ 2/3", "<", "<", "correct")
        verify_draft({"questions": [cmp_bad], "warnings": []})
        self.assertEqual(cmp_bad["status"], "uncertain")
        cmp_ok = question("10", "1.2千米 ○ 1200米", "=", "=", "correct")
        verify_draft({"questions": [cmp_ok], "warnings": []})
        self.assertEqual(cmp_ok["status"], "correct")


if __name__ == "__main__":
    unittest.main()
