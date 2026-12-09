#!/usr/bin/env python3
"""Word error rate and must-keep checks: score-wer.py <rows.jsonl> <scripts.json>

Each row is {"script": 1, "stage": "transcript" | "cleaned", "text": ...}. A transcript is compared
with the script as read, a cleaned text with the expected cleaned text. Case, punctuation, accents
and the choice between digits and number words do not count.
"""
import json, re, sys, unicodedata

UNITS = ("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen "
         "fifteen sixteen seventeen eighteen nineteen").split()
UNIT_ORDINALS = ("zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh "
                 "twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth "
                 "nineteenth").split()
TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split()
NUMBERS = {word: n for words in (UNITS, UNIT_ORDINALS) for n, word in enumerate(words)}
NUMBERS.update({word: 10 * (n + 2) for n, word in enumerate(TENS)})
NUMBERS.update({word[:-1] + "ieth": 10 * (n + 2) for n, word in enumerate(TENS)})
NUMBERS["hundred"] = 100


def written_forms(text):
    text = unicodedata.normalize("NFD", text.casefold().replace("’", "'"))
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = re.sub(r"\$\s?(\d+)\.(\d\d)", r"\1 dollars and \2 cents", text)
    text = re.sub(r"\$\s?(\d+)", r"\1 dollars", text)
    # "236.50" is dollars and cents; "3.45" is a time.
    text = re.sub(r"(\d{3,})\.(\d\d)\b", r"\1 and \2", text)
    return re.sub(r"(\d+)(?:st|nd|rd|th)\b", r"\1", text)


def words_of(text):
    cleaned = []
    for ch in written_forms(text):
        cleaned.append(" " if ch != "'" and unicodedata.category(ch)[0] in "PS" else ch)
    return "".join(cleaned).split()


def tokens(text):
    out, number = [], None
    words = words_of(text)
    for position, word in enumerate(words):
        # "two hundred and thirty six" is the same amount as "two hundred thirty six".
        if (word == "and" and number and number >= 100 and number % 100 == 0
                and 0 < NUMBERS.get("".join(words[position + 1:position + 2]), 0) < 100):
            continue
        value = NUMBERS.get(word)
        if value is None:
            if number is not None:
                out.append(str(number))
                number = None
            out.append(word)
        elif number is None:
            number = value
        elif value == 100 and 0 < number < 10:
            number *= 100
        elif (value < 100 and number >= 100 and number % 100 == 0) or (
                0 < value < 10 and number % 100 >= 20 and number % 10 == 0):
            number += value
        else:
            out.append(str(number))
            number = value
    if number is not None:
        out.append(str(number))
    return join_numbers(out)


def join_numbers(words):
    """Joins the digit groups of a phone number or a clock time, and no other neighbors."""
    out, run = [], []
    for word in words + [""]:
        if word.isdigit():
            run.append(word)
            continue
        phone = sum(map(len, run)) == 7
        clock = [len(part) for part in run] == [1, 2]
        out += ["".join(run)] if run and (phone or clock) else run
        run = []
        out.append(word)
    return out[:-1]


def edits(a, b):
    prev = list(range(len(b) + 1))
    cur = [0] * (len(b) + 1)
    for i, x in enumerate(a, 1):
        cur[0] = i
        for j, y in enumerate(b, 1):
            cur[j] = min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + (x != y))
        prev, cur = cur, prev
    return prev[-1]


def count(phrase, hyp):
    needle = tokens(phrase)
    return sum(hyp[i:i + len(needle)] == needle for i in range(len(hyp) - len(needle) + 1))


def score(row, script):
    expected = script["script" if row["stage"] == "transcript" else "cleaned"]
    ref, hyp = tokens(expected), tokens(row["text"])
    missing = []
    for item in script["mustKeep"]:
        forms = item if isinstance(item, list) else [item]
        if sum(count(f, hyp) for f in forms) < max(1, sum(count(f, ref) for f in forms)):
            missing.append(forms[0])
    return {
        **row,
        "edits": edits(ref, hyp),
        "words": len(ref),
        "missing": missing,
        "retracted": [w for w in script["retracted"] if count(w, hyp) > count(w, ref)],
        "unheard": sorted(set(ref) - set(hyp)),
    }


if __name__ == "__main__":
    scripts = {s["id"]: s for s in json.load(open(sys.argv[2], encoding="utf-8"))["scripts"]}
    for line in open(sys.argv[1], encoding="utf-8"):
        row = json.loads(line)
        print(json.dumps(score(row, scripts[row["script"]]), ensure_ascii=False))
