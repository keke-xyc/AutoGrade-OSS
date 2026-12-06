"""Conservative, exact arithmetic and linear-equation checks backed by SymPy.

This deliberately does not read handwriting, solve arbitrary word problems, or
silently change a teacher's verdict. Unsupported/ambiguous expressions are left
alone, and model text is never passed directly to eval() or sympy.sympify().
"""
import ast
import re
from fractions import Fraction
from typing import NamedTuple

import sympy as sp

MAX_AST_NODES = 80
MAX_INT_LITERAL = 1_000_000_000
MAX_RATIONAL_BOUND = 10**12
MAX_EXPONENT = 6
ALLOWED_VARS = frozenset("abcdfghkmnpqrstuvwxyz")
APPROXIMATE_WORDS = re.compile(r"约|大约|估算|保留|四舍五入|≈|\\approx")
PHYSICAL_DIMENSIONS = frozenset({"length", "area", "mass", "volume", "time", "currency", "speed", "angle"})
VERB_PREFIX_RE = re.compile(
    r"^(?:计算|脱式计算|简便计算|竖式计算|列竖式计算|口算|直接写出得数|直接写得数|求值|解方程|解比例|化简|填空|填一填|比大小|比较大小)\s*:\s*"
)
_ITEM_START_LOOKAHEAD = (
    r"(?=[\d(\\$a-zA-Z□☐_]|(?:计算|脱式计算|简便计算|竖式计算|列竖式计算|口算|直接写出得数|直接写得数|求值|解方程|解比例|化简|填空|填一填|比大小|比较大小))"
)
ITEM_INDEX_RE = re.compile(
    rf"^(?:\(\d{{1,2}}\)\s*|\d{{1,2}}\.\s+|\d{{1,2}}[)、]\s*|[①-⑳]\s*){_ITEM_START_LOOKAHEAD}"
)
BLANK_TOKEN_RE = re.compile(r"\(\s*\)|[□☐]|_{2,}")
COMPARE_BLANK_SPLIT_RE = re.compile(r"(?:[○〇◯□☐]|\(\s*\))")
REMAINDER_ANSWER_RE = re.compile(r"^(?:商\s*)?(\d+)\s*(?:……|\.{3,}|…+|余)\s*(\d+)$")
INT_DIV_STEM_RE = re.compile(r"^(\d+)\s*@\s*(\d+)$")

UNIT_SPECS: dict[str, tuple[str, Fraction]] = {
    # Area (base: m²)
    "平方千米": ("area", Fraction(1_000_000)),
    "平方公里": ("area", Fraction(1_000_000)),
    "km²": ("area", Fraction(1_000_000)),
    "km^2": ("area", Fraction(1_000_000)),
    "公顷": ("area", Fraction(10_000)),
    "hm²": ("area", Fraction(10_000)),
    "hm^2": ("area", Fraction(10_000)),
    "ha": ("area", Fraction(10_000)),
    "平方米": ("area", Fraction(1)),
    "m²": ("area", Fraction(1)),
    "m^2": ("area", Fraction(1)),
    "平方分米": ("area", Fraction(1, 100)),
    "dm²": ("area", Fraction(1, 100)),
    "dm^2": ("area", Fraction(1, 100)),
    "平方厘米": ("area", Fraction(1, 10_000)),
    "cm²": ("area", Fraction(1, 10_000)),
    "cm^2": ("area", Fraction(1, 10_000)),
    "平方毫米": ("area", Fraction(1, 1_000_000)),
    "mm²": ("area", Fraction(1, 1_000_000)),
    "mm^2": ("area", Fraction(1, 1_000_000)),
    # Volume (base: mL = cm³)
    "立方米": ("volume", Fraction(1_000_000)),
    "m³": ("volume", Fraction(1_000_000)),
    "m^3": ("volume", Fraction(1_000_000)),
    "立方分米": ("volume", Fraction(1_000)),
    "dm³": ("volume", Fraction(1_000)),
    "dm^3": ("volume", Fraction(1_000)),
    "升": ("volume", Fraction(1_000)),
    "L": ("volume", Fraction(1_000)),
    "立方厘米": ("volume", Fraction(1)),
    "cm³": ("volume", Fraction(1)),
    "cm^3": ("volume", Fraction(1)),
    "毫升": ("volume", Fraction(1)),
    "mL": ("volume", Fraction(1)),
    "ml": ("volume", Fraction(1)),
    "立方毫米": ("volume", Fraction(1, 1_000)),
    "mm³": ("volume", Fraction(1, 1_000)),
    "mm^3": ("volume", Fraction(1, 1_000)),
    # Speed (base: m/s)
    "千米/时": ("speed", Fraction(5, 18)),
    "千米每小时": ("speed", Fraction(5, 18)),
    "km/h": ("speed", Fraction(5, 18)),
    "米/分": ("speed", Fraction(1, 60)),
    "m/min": ("speed", Fraction(1, 60)),
    "米/秒": ("speed", Fraction(1)),
    "m/s": ("speed", Fraction(1)),
    # Length (base: m)
    "万米": ("length", Fraction(10_000)),
    "千米": ("length", Fraction(1_000)),
    "公里": ("length", Fraction(1_000)),
    "km": ("length", Fraction(1_000)),
    "米": ("length", Fraction(1)),
    "m": ("length", Fraction(1)),
    "分米": ("length", Fraction(1, 10)),
    "dm": ("length", Fraction(1, 10)),
    "厘米": ("length", Fraction(1, 100)),
    "cm": ("length", Fraction(1, 100)),
    "毫米": ("length", Fraction(1, 1_000)),
    "mm": ("length", Fraction(1, 1_000)),
    # Mass (base: g)
    "万吨": ("mass", Fraction(10_000_000_000)),
    "吨": ("mass", Fraction(1_000_000)),
    "t": ("mass", Fraction(1_000_000)),
    "千克": ("mass", Fraction(1_000)),
    "公斤": ("mass", Fraction(1_000)),
    "kg": ("mass", Fraction(1_000)),
    "斤": ("mass", Fraction(500)),
    "克": ("mass", Fraction(1)),
    "g": ("mass", Fraction(1)),
    # Time (base: s; omit bare "分" due to ambiguity with money/score)
    "小时": ("time", Fraction(3_600)),
    "时": ("time", Fraction(3_600)),
    "h": ("time", Fraction(3_600)),
    "分钟": ("time", Fraction(60)),
    "min": ("time", Fraction(60)),
    "秒": ("time", Fraction(1)),
    "s": ("time", Fraction(1)),
    # Currency (base: 元; omit bare "分")
    "万元": ("currency", Fraction(10_000)),
    "元": ("currency", Fraction(1)),
    "角": ("currency", Fraction(1, 10)),
    # Angle (base: deg)
    "度": ("angle", Fraction(1)),
    "°": ("angle", Fraction(1)),
    # Scaled discrete classifiers
    "万件": ("unit:件", Fraction(10_000)),
    "万人": ("unit:人", Fraction(10_000)),
    "万棵": ("unit:棵", Fraction(10_000)),
}

for _unit in (
    "MB", "mb", "GB", "gb",
    "件", "棵", "人", "瓶", "本", "个", "分", "天", "日", "次", "声", "块", "只", "头", "辆",
    "套", "箱", "袋", "盒", "支", "条", "张", "页", "排", "组", "份", "名", "位", "朵", "粒",
    "颗", "根", "段", "道", "题",
):
    UNIT_SPECS[_unit] = (f"unit:{_unit}", Fraction(1))

_SORTED_UNIT_PATTERN = "|".join(re.escape(u) for u in sorted(UNIT_SPECS, key=len, reverse=True))
UNIT_SUFFIX_CAPTURE = re.compile(rf"\s*[（(]?\s*({_SORTED_UNIT_PATTERN})\s*[）)]?$")
COMMON_UNIT_SUFFIX = re.compile(rf"(?:\s*[（(]?\s*(?:{_SORTED_UNIT_PATTERN})\s*[）)]?)+$")
_COMPOUND_DIMENSIONS = frozenset({"length", "area", "mass", "volume", "time", "currency"})
_CONTEXTUAL_FEN: dict[str, Fraction] = {
    "time": Fraction(60),
    "currency": Fraction(1, 100),
}
_COMPOUND_PART_RE = re.compile(
    rf"(\d+(?:\.\d+)?(?:\s*/\s*\d+(?:\.\d+)?)?)\s*({_SORTED_UNIT_PATTERN})"
)
_SINGLE_LITERAL_RE = re.compile(
    r"^(?:"
    r"\d+(?:\.\d+)?"
    r"|\d+(?:\.\d+)?%"
    r"|\d+(?:\.\d+)?\s*/\s*\d+(?:\.\d+)?"
    r"|\d+(?:\s+|\s*又\s*)\d+\s*/\s*\d+"
    r"|(?:\d+(?:\s*又\s*|\s*))?\\(?:d|t)?frac\{\s*[+-]?\d+(?:\.\d+)?\s*\}\{\s*[+-]?\d+(?:\.\d+)?\s*\}"
    r")$"
)


class Quantity(NamedTuple):
    base_value: Fraction
    dimension: str
    unit: str


class UnsupportedArithmetic(Exception):
    pass


def _replace_latex_fractions(value: str) -> str:
    value = value.replace(r"\dfrac", r"\frac").replace(r"\tfrac", r"\frac")
    # Mixed numbers like 8\frac{1}{3} or 8又\frac{1}{3} require integer numerator/denominator;
    # symbolic products like 3\frac{x}{4} fall through to general \frac expansion.
    value = re.sub(
        r"(?<![\d.])(\d+)\s*(?:又\s*)?\\frac\{\s*(\d+)\s*\}\{\s*(\d+)\s*\}",
        lambda m: f"({m[1]}+((" + m[2] + ")/(" + m[3] + ")))",
        value,
    )
    for _ in range(4):
        updated = re.sub(
            r"\\frac\{([^{}]+)\}\{([^{}]+)\}",
            lambda m: "((" + m[1] + ")/(" + m[2] + "))",
            value,
        )
        if updated == value:
            break
        value = updated
    return value


def _replace_exponents_and_braces(value: str) -> str:
    value = value.replace("²", "**2").replace("³", "**3")
    value = re.sub(r"\^\{\s*(\d+)\s*\}", r"**\1", value)
    value = re.sub(r"\^(\d+)", r"**\1", value)
    value = value.replace(r"\{", "(").replace(r"\}", ")")
    value = value.replace("{", "(").replace("}", ")")
    return value


def _strip_thousands_commas(value: str) -> str:
    return re.sub(r"(?<![\d.])(\d{1,3}(?:,\d{3})+)(?![\d,])", lambda m: m.group(1).replace(",", ""), value)


def _common_clean(raw: str) -> str:
    if not isinstance(raw, str) or len(raw) > 320:
        raise UnsupportedArithmetic()
    value = raw.strip().replace("\r", " ").replace("\n", " ")
    value = (
        value.replace("（", "(")
        .replace("）", ")")
        .replace("［", "[")
        .replace("］", "]")
        .replace("【", "[")
        .replace("】", "]")
        .replace("｛", "{")
        .replace("｝", "}")
        .replace("：", ":")
        .replace("％", "%")
        .replace("−", "-")
        .replace("－", "-")
        .replace("＋", "+")
        .replace("＝", "=")
    )
    value = value.replace(r"\(", "").replace(r"\)", "").replace(r"\[", "").replace(r"\]", "")
    value = value.replace(r"\left", "").replace(r"\right", "").replace(r"\%", "%")
    value = value.replace(r"\,", " ").replace(r"\;", " ").replace(r"\quad", " ").replace(r"\qquad", " ")
    value = value.replace("[", "(").replace("]", ")")
    value = value.replace(r"\times", "*").replace(r"\cdot", "*").replace(r"\div", "@")
    value = value.replace("×", "*").replace("·", "*").replace("÷", "@")
    for _ in range(2):
        prev = value
        value = ITEM_INDEX_RE.sub("", value).strip()
        value = VERB_PREFIX_RE.sub("", value).strip()
        if value == prev:
            break
    return value


def _strip_outer_delimiters(value: str) -> str:
    for _ in range(3):
        prev = value
        value = value.strip()
        if value.startswith("="):
            value = value[1:].strip()
        if value.endswith("="):
            value = value[:-1].strip()
        if value.startswith("$$") and value.endswith("$$") and len(value) > 4:
            value = value[2:-2].strip()
        elif value.startswith("$") and value.endswith("$") and len(value) > 2:
            value = value[1:-1].strip()
        else:
            value = value.strip("$").strip()
        if value == prev:
            break
    return value


def _normalize(raw: str) -> str:
    value = _strip_outer_delimiters(_common_clean(raw))
    if not value:
        raise UnsupportedArithmetic()
    value = _strip_thousands_commas(value)
    if re.search(r"\d+(?:\.\d+)?\s*/\s*\d+(?:\.\d+)?\s*/\s*\d+", value):
        raise UnsupportedArithmetic()  # ambiguous chained fraction notation
    # Handle mixed numbers before removing spaces so "8 1/3" never merges into "81/3".
    value = re.sub(
        r"(?<![\d./])(\d+)\s+(\d+)\s*/\s*(\d+)(?![\d./])",
        lambda m: f"({m[1]}+{m[2]}/{m[3]})",
        value,
    )
    value = _replace_latex_fractions(value)
    value = _replace_exponents_and_braces(value)
    if re.search(r"(?:\d\s+[\d.]|\.\s+\d)", value):
        raise UnsupportedArithmetic()
    value = re.sub(r"\s+", "", value)
    value = re.sub(
        r"(?<!\d)(\d+)又(\d+)/(\d+)(?!\d)",
        lambda m: f"({m[1]}+{m[2]}/{m[3]})",
        value,
    )
    if re.search(r"\d+(?:\.\d+)?/\d+(?:\.\d+)?/\d+", value):
        raise UnsupportedArithmetic()
    value = re.sub(
        r"(?<![\d./])(\d+(?:\.\d+)?)/(\d+(?:\.\d+)?)(?![\d./]|\*\*)",
        lambda m: f"({m[1]}/{m[2]})",
        value,
    )
    value = re.sub(
        r"(?<![\d.])(\d+(?:\.\d+)?)%",
        lambda m: f"({m[1]}/100)",
        value,
    )
    # Explicit division is different from the slash within a fraction literal.
    value = value.replace("@", "/")
    if not re.fullmatch(r"[0-9+\-*/().]+", value):
        raise UnsupportedArithmetic()
    return value


def _normalize_algebraic(raw: str) -> str:
    """Normalize one side of an algebraic equation/check expression safely."""
    value = _strip_outer_delimiters(_common_clean(raw))
    if not value:
        raise UnsupportedArithmetic()
    value = _strip_thousands_commas(value)
    if re.search(r"\d+(?:\.\d+)?\s*/\s*\d+(?:\.\d+)?\s*/\s*\d+", value):
        raise UnsupportedArithmetic()
    value = re.sub(
        r"(?<![\d./])(\d+)\s+(\d+)\s*/\s*(\d+)(?![\d./])",
        lambda m: f"({m[1]}+{m[2]}/{m[3]})",
        value,
    )
    value = _replace_latex_fractions(value)
    value = _replace_exponents_and_braces(value)
    if re.search(r"(?:\d\s+[\d.]|\.\s+\d)", value):
        raise UnsupportedArithmetic()
    value = re.sub(r"\s+", "", value)
    value = re.sub(
        r"(?<!\d)(\d+)又(\d+)/(\d+)(?!\d)",
        lambda m: f"({m[1]}+{m[2]}/{m[3]})",
        value,
    )
    if re.search(r"\d+(?:\.\d+)?/\d+(?:\.\d+)?/\d+", value):
        raise UnsupportedArithmetic()
    value = re.sub(
        r"(?<![\d./])(\d+(?:\.\d+)?)/(\d+(?:\.\d+)?)(?![\d./]|\*\*)",
        lambda m: f"({m[1]}/{m[2]})",
        value,
    )
    value = re.sub(
        r"(?<![\d.])(\d+(?:\.\d+)?)%",
        lambda m: f"({m[1]}/100)",
        value,
    )
    value = value.replace("@", "/")
    # Allow standard algebraic implicit multiplication: 3x, (1/2)x, 2(x+1), (x+1)(x-1)
    value = re.sub(r"(\d|\))([a-zA-Z(])", r"\1*\2", value)
    value = re.sub(r"([a-zA-Z])\(", r"\1*(", value)
    if not re.fullmatch(r"[0-9a-zA-Z+\-*/().]+", value):
        raise UnsupportedArithmetic()
    return value


def _eval(tree) -> Fraction:
    if isinstance(tree, ast.Expression):
        return _eval(tree.body)
    if isinstance(tree, ast.Constant) and type(tree.value) is int:
        if abs(tree.value) > MAX_INT_LITERAL:
            raise UnsupportedArithmetic()
        return Fraction(tree.value)
    if isinstance(tree, ast.Constant) and type(tree.value) is float:
        return Fraction(str(tree.value))
    if isinstance(tree, ast.UnaryOp) and isinstance(tree.op, (ast.UAdd, ast.USub)):
        number = _eval(tree.operand)
        return number if isinstance(tree.op, ast.UAdd) else -number
    if isinstance(tree, ast.BinOp) and isinstance(tree.op, (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow)):
        left, right = _eval(tree.left), _eval(tree.right)
        if isinstance(tree.op, ast.Add):
            number = left + right
        elif isinstance(tree.op, ast.Sub):
            number = left - right
        elif isinstance(tree.op, ast.Mult):
            number = left * right
        elif isinstance(tree.op, ast.Div):
            if not right:
                raise UnsupportedArithmetic()
            number = left / right
        else:
            if right.denominator != 1 or not 0 <= right.numerator <= MAX_EXPONENT:
                raise UnsupportedArithmetic()
            number = left ** right.numerator
        if abs(number.numerator) > MAX_RATIONAL_BOUND or number.denominator > MAX_RATIONAL_BOUND:
            raise UnsupportedArithmetic()
        return number
    raise UnsupportedArithmetic()


def _to_sympy(tree, symbols_map: dict[str, sp.Symbol]):
    if isinstance(tree, ast.Expression):
        return _to_sympy(tree.body, symbols_map)
    if isinstance(tree, ast.Constant) and type(tree.value) is int:
        if abs(tree.value) > MAX_INT_LITERAL:
            raise UnsupportedArithmetic()
        return sp.Rational(tree.value)
    if isinstance(tree, ast.Constant) and type(tree.value) is float:
        return sp.Rational(str(tree.value))
    if isinstance(tree, ast.Name):
        name = tree.id.lower()
        if len(name) != 1 or name not in ALLOWED_VARS:
            raise UnsupportedArithmetic()
        if name not in symbols_map:
            if len(symbols_map) >= 3:
                raise UnsupportedArithmetic()
            symbols_map[name] = sp.Symbol(name, real=True)
        return symbols_map[name]
    if isinstance(tree, ast.UnaryOp) and isinstance(tree.op, (ast.UAdd, ast.USub)):
        operand = _to_sympy(tree.operand, symbols_map)
        return operand if isinstance(tree.op, ast.UAdd) else -operand
    if isinstance(tree, ast.BinOp) and isinstance(tree.op, (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow)):
        left = _to_sympy(tree.left, symbols_map)
        right = _to_sympy(tree.right, symbols_map)
        if isinstance(tree.op, ast.Add):
            return left + right
        if isinstance(tree.op, ast.Sub):
            return left - right
        if isinstance(tree.op, ast.Mult):
            return left * right
        if isinstance(tree.op, ast.Div):
            if right == 0:
                raise UnsupportedArithmetic()
            return left / right
        if not right.is_Integer or not 0 <= int(right) <= MAX_EXPONENT:
            raise UnsupportedArithmetic()
        return left ** int(right)
    raise UnsupportedArithmetic()


def _parse_sympy_expr(raw: str, symbols_map: dict[str, sp.Symbol]):
    expression = _normalize_algebraic(raw)
    tree = ast.parse(expression, mode="eval")
    if len(list(ast.walk(tree))) > MAX_AST_NODES:
        raise UnsupportedArithmetic()
    return _to_sympy(tree, symbols_map)


def _sympy_to_fraction(value) -> Fraction | None:
    simplified = sp.simplify(value)
    if not simplified.is_Rational:
        return None
    p, q = int(simplified.p), int(simplified.q)
    if abs(p) > MAX_RATIONAL_BOUND or q > MAX_RATIONAL_BOUND or q == 0:
        return None
    return Fraction(p, q)


def numeric_value(text: str) -> Fraction | None:
    """Parse an entire numeric answer; never extract a number from prose."""
    try:
        expression = _normalize(text)
        tree = ast.parse(expression, mode="eval")
        if len(list(ast.walk(tree))) > MAX_AST_NODES:
            return None
        return _eval(tree)
    except (UnsupportedArithmetic, SyntaxError, ValueError, OverflowError, ZeroDivisionError, RecursionError):
        return None


def _clean_answer_shell(text: str) -> str:
    cleaned = text.strip()
    cleaned = cleaned.replace("：", ":").replace("＝", "=")
    cleaned = re.sub(r"^(?:参考答案|答案|答|解)\s*:\s*", "", cleaned)
    cleaned = cleaned.replace(r"\(", "").replace(r"\)", "").replace(r"\[", "").replace(r"\]", "").strip("$").strip()
    # Unwrap LaTeX text/unit wrappers like \text{米}, \mathrm{cm}, 30^{\circ}, 30^\circ
    cleaned = re.sub(r"\\(?:text|mathrm|operatorname|mbox)\{([^{}]+)\}", r"\1", cleaned)
    cleaned = re.sub(r"\^\{\s*\\circ\s*\}|\^\\circ|\\circ(?![A-Za-z])", "°", cleaned)
    cleaned = re.sub(r"\\[,; ]|\\q?quad", "", cleaned)
    cleaned = re.sub(r"(?<![A-Za-z])(km|dm|cm|mm|hm|m)\^\{?2\}?", r"\1²", cleaned)
    cleaned = re.sub(r"(?<![A-Za-z])(dm|cm|mm|m)\^\{?3\}?", r"\1³", cleaned)
    # Allow single-variable equation answer like "x = 5" or "x=1/2"
    cleaned = re.sub(r"^[a-zA-Z]\s*=\s*", "", cleaned)
    cleaned = cleaned.rstrip("。.,;；").strip()
    return cleaned


def _single_literal_value(text: str) -> Fraction | None:
    """Parse a standalone numeric literal only; reject unevaluated multi-term expressions like '2+3' or '20-3'."""
    if not isinstance(text, str) or not text.strip():
        return None
    try:
        cleaned = _strip_thousands_commas(_strip_outer_delimiters(_common_clean(text)))
    except UnsupportedArithmetic:
        return None
    if not cleaned:
        return None
    unwrapped = _unwrap_matching_parens(cleaned)
    if unwrapped and unwrapped[0] in "+-":
        unwrapped = _unwrap_matching_parens(unwrapped[1:].strip())
    if not _SINGLE_LITERAL_RE.fullmatch(unwrapped):
        return None
    return numeric_value(text)


def plain_numeric_answer(text: str) -> Fraction | None:
    """Parse a pure single-literal numeric answer while allowing common shells like '答案：5。'."""
    if not isinstance(text, str) or not text.strip() or len(text) > 240:
        return None
    if APPROXIMATE_WORDS.search(text):
        return None
    direct = _single_literal_value(text)
    if direct is not None:
        return direct
    cleaned = _clean_answer_shell(text)
    return _single_literal_value(cleaned) if cleaned else None


def _parse_compound_quantity(cleaned: str) -> Quantity | None:
    """Parse descending same-dimension compound units such as '1小时30分' or '2米50厘米'."""
    pos = 0
    raw_parts: list[tuple[str, str]] = []
    for match in _COMPOUND_PART_RE.finditer(cleaned):
        if cleaned[pos : match.start()].strip():
            return None
        raw_parts.append((match.group(1), match.group(2)))
        pos = match.end()
    if pos != len(cleaned) or not 2 <= len(raw_parts) <= 4:
        return None

    explicit_dims: set[str] = set()
    for _, unit in raw_parts:
        if unit == "分":
            continue
        dim, _ = UNIT_SPECS[unit]
        if dim not in _COMPOUND_DIMENSIONS:
            return None
        explicit_dims.add(dim)
    if len(explicit_dims) != 1:
        return None
    dim = next(iter(explicit_dims))

    total = Fraction(0)
    prev_factor: Fraction | None = None
    for num_text, unit in raw_parts:
        if unit == "分":
            factor = _CONTEXTUAL_FEN.get(dim)
            if factor is None:
                return None
        else:
            unit_dim, factor = UNIT_SPECS[unit]
            if unit_dim != dim:
                return None
        norm_num = re.sub(r"^0+(?=\d)", "", num_text)
        val = numeric_value(norm_num)
        if val is None or val < 0:
            return None
        if prev_factor is not None and not (factor < prev_factor):
            return None
        prev_factor = factor
        total += val * factor
    return Quantity(total, dim, raw_parts[0][1])


def parse_quantity(text: str, default_unit: str = "") -> Quantity | None:
    """Parse a standalone numeric answer with an optional recognized elementary unit."""
    if not isinstance(text, str) or not text.strip() or len(text) > 240:
        return None
    if APPROXIMATE_WORDS.search(text):
        return None
    cleaned = _clean_answer_shell(text)
    if not cleaned:
        return None
    unit = ""
    match = UNIT_SUFFIX_CAPTURE.search(cleaned)
    if match:
        candidate_num = cleaned[: match.start()].strip()
        val = _single_literal_value(candidate_num) if candidate_num else None
        if val is not None:
            unit = match.group(1)
            dim, factor = UNIT_SPECS[unit]
            return Quantity(val * factor, dim, unit)
    compound = _parse_compound_quantity(cleaned)
    if compound is not None:
        return compound
    val = _single_literal_value(cleaned)
    if val is None:
        return None
    if default_unit and default_unit.strip() in UNIT_SPECS:
        u = default_unit.strip()
        dim, factor = UNIT_SPECS[u]
        return Quantity(val * factor, dim, u)
    return Quantity(val, "", "")


def quantities_compare(text_a: str, text_b: str) -> bool | None:
    """Conservatively compare two standalone answers, accounting for physical unit conversion.

    Returns True (equal), False (definitely unequal), or None (cannot safely compare).
    """
    qa = parse_quantity(text_a)
    qb = parse_quantity(text_b)
    if qa is None or qb is None:
        return None
    if qa.dimension == qb.dimension:
        return qa.base_value == qb.base_value
    if qa.dimension in PHYSICAL_DIMENSIONS and qb.dimension in PHYSICAL_DIMENSIONS:
        return False
    return None


def numeric_with_unit(text: str) -> Fraction | None:
    """Parse a standalone single-literal answer that may include common prefixes or elementary units."""
    if not isinstance(text, str) or not text.strip() or len(text) > 240:
        return None
    if APPROXIMATE_WORDS.search(text):
        return None
    direct = _single_literal_value(text)
    if direct is not None:
        return direct
    cleaned = _clean_answer_shell(text)
    cleaned = COMMON_UNIT_SUFFIX.sub("", cleaned).strip()
    cleaned = cleaned.rstrip("。.,;；").strip()
    if not cleaned:
        return None
    return _single_literal_value(cleaned)


def _unwrap_matching_parens(value: str) -> str:
    while len(value) >= 2 and value[0] == "(" and value[-1] == ")":
        depth = 0
        wraps_all = True
        for idx, ch in enumerate(value):
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0 and idx < len(value) - 1:
                    wraps_all = False
                    break
        if not wraps_all or depth != 0:
            break
        value = value[1:-1].strip()
    return value


def _is_single_literal(raw: str) -> bool:
    cleaned = _strip_thousands_commas(_strip_outer_delimiters(_common_clean(raw)))
    if not cleaned:
        return True
    cleaned = _unwrap_matching_parens(cleaned)
    if cleaned and cleaned[0] in "+-":
        cleaned = cleaned[1:].strip()
        cleaned = _unwrap_matching_parens(cleaned)
    return bool(_SINGLE_LITERAL_RE.fullmatch(cleaned))


def arithmetic_value(question: str) -> Fraction | None:
    """Only self-contained, purely arithmetic exercises qualify."""
    try:
        # A single literal, fraction, mixed number, or percentage is not an arithmetic exercise.
        if _is_single_literal(question):
            return None
        expression = _normalize(question)
        if not any(op in expression for op in ("+", "-", "*", "/")):
            return None
        tree = ast.parse(expression, mode="eval")
        if len(list(ast.walk(tree))) > MAX_AST_NODES or not isinstance(tree.body, ast.BinOp):
            return None
        return _eval(tree)
    except (UnsupportedArithmetic, SyntaxError, ValueError, OverflowError, ZeroDivisionError, RecursionError):
        return None


def solve_linear_equation(question: str) -> tuple[str, Fraction] | None:
    """Safely solve an elementary single-variable linear equation, proportion, or single-blank equation using SymPy."""
    try:
        cleaned = _common_clean(question)
        cleaned = _strip_outer_delimiters(cleaned)
        if cleaned.count("=") != 1:
            return None
        # Expand LaTeX fractions before checking for unknown letters so blanks with \frac still resolve.
        cleaned = _replace_latex_fractions(cleaned)
        if not re.search(r"[a-zA-Z]", cleaned):
            blanks = BLANK_TOKEN_RE.findall(cleaned)
            if len(blanks) == 1:
                cleaned = BLANK_TOKEN_RE.sub("x", cleaned, count=1)
        lhs_raw, rhs_raw = [part.strip() for part in cleaned.split("=", 1)]
        if not lhs_raw or not rhs_raw:
            return None
        # Support two-sided ("x : 4 = 3 : 2") and single-sided ("x : 4 = 3/2") proportions.
        if ":" in lhs_raw or ":" in rhs_raw:
            if lhs_raw.count(":") > 1 or rhs_raw.count(":") > 1:
                return None
            if ":" in lhs_raw:
                la, lb = [p.strip() for p in lhs_raw.split(":", 1)]
                if not la or not lb:
                    return None
                lhs_raw = f"({la})@({lb})"
            if ":" in rhs_raw:
                ra, rb = [p.strip() for p in rhs_raw.split(":", 1)]
                if not ra or not rb:
                    return None
                rhs_raw = f"({ra})@({rb})"
        symbols_map: dict[str, sp.Symbol] = {}
        lhs = _parse_sympy_expr(lhs_raw, symbols_map)
        rhs = _parse_sympy_expr(rhs_raw, symbols_map)
        if len(symbols_map) != 1:
            return None
        var_name, sym = next(iter(symbols_map.items()))
        diff = sp.together(lhs - rhs)
        numer, denom = sp.fraction(diff)
        poly = sp.Poly(sp.expand(numer), sym)
        if poly.degree() != 1:
            return None
        coeffs = poly.all_coeffs()
        if coeffs[0] == 0:
            return None
        root = sp.simplify(-coeffs[1] / coeffs[0])
        if denom != 1 and sp.simplify(denom.subs(sym, root)) == 0:
            return None
        exact = _sympy_to_fraction(root)
        if exact is None:
            return None
        return var_name, exact
    except (UnsupportedArithmetic, SyntaxError, ValueError, TypeError, ZeroDivisionError, OverflowError, RecursionError, sp.SympifyError):
        return None


def evaluate_check(check_spec: dict | None) -> Fraction | None:
    """Independently compute an exact Fraction from a structured diagram verification spec.

    Supported formats:
      - {"expr": "(36 - 6) / 2"}
      - {"equation": "2*x + 6 = 36", "solve_for": "x", "answer_expr": "x"}
      - {"equations": ["x + y = 10", "2*x + 4*y = 32"], "answer_expr": "y"}
    """
    if not isinstance(check_spec, dict):
        return None
    try:
        expr_text = check_spec.get("expr")
        if isinstance(expr_text, str) and expr_text.strip():
            symbols_map: dict[str, sp.Symbol] = {}
            expr = _parse_sympy_expr(expr_text, symbols_map)
            if symbols_map:
                return None
            return _sympy_to_fraction(expr)

        raw_equations = check_spec.get("equations")
        if not raw_equations and isinstance(check_spec.get("equation"), str) and check_spec["equation"].strip():
            raw_equations = [check_spec["equation"]]
        if not isinstance(raw_equations, list) or not 1 <= len(raw_equations) <= 3:
            return None

        symbols_map = {}
        eq_exprs = []
        for raw_eq in raw_equations:
            if not isinstance(raw_eq, str) or raw_eq.count("=") != 1:
                return None
            lhs_raw, rhs_raw = raw_eq.split("=", 1)
            lhs = _parse_sympy_expr(lhs_raw, symbols_map)
            rhs = _parse_sympy_expr(rhs_raw, symbols_map)
            diff = sp.together(lhs - rhs)
            numer, denom = sp.fraction(diff)
            if denom.free_symbols:
                # Reject rational denominators with variables in multi-equation check for predictability.
                return None
            eq_exprs.append(sp.expand(numer))
        if not 1 <= len(symbols_map) <= 3:
            return None
        ordered_syms = [symbols_map[k] for k in sorted(symbols_map)]
        # Verify every equation is linear in ordered_syms
        for expr in eq_exprs:
            poly = sp.Poly(expr, *ordered_syms)
            if poly.total_degree() > 1:
                return None
        sol_set = sp.linsolve(eq_exprs, ordered_syms)
        if len(sol_set) != 1:
            return None
        solution_tuple = next(iter(sol_set))
        if any(getattr(val, "free_symbols", None) for val in solution_tuple):
            return None
        subs = dict(zip(ordered_syms, solution_tuple))

        answer_expr_raw = check_spec.get("answer_expr") or check_spec.get("solve_for")
        if not isinstance(answer_expr_raw, str) or not answer_expr_raw.strip():
            if len(ordered_syms) == 1:
                return _sympy_to_fraction(solution_tuple[0])
            return None
        target_symbols = dict(symbols_map)
        target = _parse_sympy_expr(answer_expr_raw, target_symbols)
        if set(target_symbols) - set(symbols_map):
            return None
        return _sympy_to_fraction(target.subs(subs))
    except (UnsupportedArithmetic, SyntaxError, ValueError, TypeError, ZeroDivisionError, OverflowError, RecursionError, sp.SympifyError):
        return None


def _empty_answer(text: str) -> bool:
    return not text or re.sub(r"\s+", "", text) in {"未作答", "没作答", "没有作答", "空", "空白", "无", "未填写"}


def _multiple_subquestions(text: str) -> bool:
    """Explicit printed subquestion markers in a single model question."""
    markers = re.findall(r"[（(]\s*(\d{1,2})\s*[）)]", text or "")
    return len(set(markers)) >= 2


def _integer_division_pair(question: str) -> tuple[int, int] | None:
    """Detect a pure non-negative integer division exercise 'A ÷ B' (B > 0) for remainder checks."""
    try:
        cleaned = _strip_thousands_commas(_strip_outer_delimiters(_common_clean(question)))
    except UnsupportedArithmetic:
        return None
    match = INT_DIV_STEM_RE.fullmatch(cleaned)
    if not match:
        return None
    dividend, divisor = int(match.group(1)), int(match.group(2))
    if divisor <= 0 or dividend > MAX_INT_LITERAL or divisor > MAX_INT_LITERAL:
        return None
    return dividend, divisor


def parse_remainder_answer(text: str) -> tuple[int, int] | None:
    """Parse elementary quotient-remainder answers like '3……2', '3...2', '3余2', '商3余2'."""
    if not isinstance(text, str) or not text.strip() or len(text) > 120:
        return None
    cleaned = _clean_answer_shell(text)
    match = REMAINDER_ANSWER_RE.fullmatch(cleaned)
    if not match:
        return None
    q, r = int(match.group(1)), int(match.group(2))
    if q > MAX_INT_LITERAL or r > MAX_INT_LITERAL:
        return None
    return q, r


def _eval_compare_side(side: str) -> Quantity | None:
    q = parse_quantity(side)
    if q is not None:
        return q
    val = arithmetic_value(side)
    if val is not None:
        return Quantity(val, "", "")
    return None


def compare_blank_relation(question: str) -> str | None:
    """Compute exact '>' / '<' / '=' for a single-blank comparison item like '3/4 ○ 2/3' or '1.2千米 ○ 1200米'."""
    try:
        cleaned = _common_clean(question)
    except UnsupportedArithmetic:
        return None
    if any(ch in cleaned for ch in ("=", "<", ">", "＜", "＞")):
        return None
    parts = COMPARE_BLANK_SPLIT_RE.split(cleaned)
    if len(parts) != 2:
        return None
    left_raw, right_raw = parts[0].strip(), parts[1].strip()
    if not left_raw or not right_raw:
        return None
    ql = _eval_compare_side(left_raw)
    qr = _eval_compare_side(right_raw)
    if ql is None or qr is None or ql.dimension != qr.dimension:
        return None
    if ql.base_value > qr.base_value:
        return ">"
    if ql.base_value < qr.base_value:
        return "<"
    return "="


def clean_relation_symbol(text: str) -> str | None:
    """Parse a standalone comparison answer '>', '<', or '='."""
    if not isinstance(text, str) or not text.strip() or len(text) > 60:
        return None
    cleaned = text.strip().replace("：", ":").replace("＞", ">").replace("＜", "<").replace("＝", "=")
    cleaned = re.sub(r"^(?:参考答案|答案|答)\s*:\s*", "", cleaned)
    cleaned = cleaned.replace(r"\(", "").replace(r"\)", "").replace(r"\[", "").replace(r"\]", "").strip("$").strip()
    cleaned = cleaned.rstrip("。.,;；").strip()
    return cleaned if cleaned in (">", "<", "=") else None


def verify_draft(result, page=1):
    """Add a *review warning*, never an automatic correctness judgment.

    Called before validate_grading: warning_indices become linked to question
    IDs by that existing validation function.
    """
    warnings = result.setdefault("warnings", [])
    for question in result.get("questions", []):
        stem = question.get("question", "")
        actual = arithmetic_value(stem)
        equation_solution = None if actual is not None else solve_linear_equation(stem)
        compare_rel = None if (actual is not None or equation_solution is not None) else compare_blank_relation(stem)
        student_text = question.get("student_answer", "").strip()
        expected_text = question.get("expected_answer", "").strip()
        status = question.get("status")
        is_approx = bool(APPROXIMATE_WORDS.search(stem + " " + question.get("explanation", "")))
        problems = []
        if actual is None and equation_solution is None and compare_rel is None and _multiple_subquestions(stem):
            problems.append("一道题中出现多个独立小问，请核实是否需要拆分逐问批改")
        if actual is not None and not is_approx:
            expected = plain_numeric_answer(expected_text)
            student = plain_numeric_answer(student_text)
            if expected is not None and expected != actual:
                problems.append("模型参考答案与独立分数计算不一致")
            if student is not None and status == "correct" and student != actual:
                problems.append("模型判为正确，但学生数值与独立计算不一致")
            if student is not None and status == "incorrect" and student == actual:
                problems.append("模型判为错误，但学生数值与独立计算一致")
            div_pair = _integer_division_pair(stem)
            if div_pair is not None:
                true_qr = divmod(div_pair[0], div_pair[1])
                valid_rem = true_qr if true_qr[1] > 0 else None
                exp_rem = parse_remainder_answer(expected_text)
                stu_rem = parse_remainder_answer(student_text)
                if exp_rem is not None and exp_rem != valid_rem:
                    problems.append("模型参考答案与独立带余除法计算不一致")
                if stu_rem is not None and status == "correct" and stu_rem != valid_rem:
                    problems.append("模型判为正确，但学生带余除法商或余数与独立计算不一致")
                if valid_rem is not None and stu_rem is not None and status == "incorrect" and stu_rem == valid_rem:
                    problems.append("模型判为错误，但学生带余除法商和余数与独立计算一致")
        elif equation_solution is not None and not is_approx:
            _, root = equation_solution
            expected = numeric_with_unit(expected_text)
            student = numeric_with_unit(student_text)
            if expected is not None and expected != root:
                problems.append("模型参考答案与独立方程求解不一致")
            if student is not None and status == "correct" and student != root:
                problems.append("模型判为正确，但学生解与独立方程求解不一致")
            if student is not None and status == "incorrect" and student == root:
                problems.append("模型判为错误，但学生解与独立方程求解一致")
        elif compare_rel is not None and not is_approx:
            exp_rel = clean_relation_symbol(expected_text)
            stu_rel = clean_relation_symbol(student_text)
            if exp_rel is not None and exp_rel != compare_rel:
                problems.append("模型参考答案与独立大小比较不一致")
            if stu_rel is not None and status == "correct" and stu_rel != compare_rel:
                problems.append("模型判为正确，但学生比较符号与独立计算不一致")
            if stu_rel is not None and status == "incorrect" and stu_rel == compare_rel:
                problems.append("模型判为错误，但学生比较符号与独立计算一致")
        elif not is_approx:
            # Conservative consistency check when both answers are exact numbers or comparable quantities with units.
            cmp_result = quantities_compare(student_text, expected_text)
            if cmp_result is not None:
                if status == "correct" and not cmp_result:
                    problems.append("模型判为正确，但提取到的学生数值/单位与参考答案不一致")
                elif status == "incorrect" and cmp_result:
                    problems.append("模型判为错误，但提取到的学生数值/单位与参考答案相等")
        if status in ("correct", "incorrect") and _empty_answer(student_text):
            problems.append("模型已作出对错判断，但没有提取到学生答案")
        if status == "blank" and not _empty_answer(student_text):
            problems.append("模型判为未作答，但提取到了学生书写内容")
        if not problems:
            continue
        question["status"] = "uncertain"
        reason = "；".join(problems) + "，请核对照片中的原题与最终作答。"
        question["explanation"] = (reason + " " + question.get("explanation", ""))[:3000]
        if len(warnings) < 20:
            index = len(warnings)
            warnings.append("第" + str(page) + "页·" + str(question.get("number", "题目"))[:100] + "：" + reason)
            question["warning_indices"] = list(dict.fromkeys(question.get("warning_indices", []) + [index]))[:20]
    return result


def verify_text_verdict(question, verdict):
    """Re-check text-only model judgment without altering persisted review notes.

    The model's four verdict fields are the only returned changes. Conflicts
    become uncertain and retain the old transcription and all image anchors.
    """
    candidate = {**question, **verdict}
    verify_draft({"questions": [candidate], "warnings": []}, page=question.get("page", 1))
    return {key: candidate[key] for key in ("status", "expected_answer", "explanation", "knowledge_point")}
