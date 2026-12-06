"""Rebuild the checked-in spelling cards. Used by editors, never by the browser.

Usage: python3 scripts/prepare-daily-rules.py /usr/share/dict/words
The supplied English word list is used to reject alternative real spellings.
Only the four approved choices per blank are saved in the project.
"""
import argparse
import itertools
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONTENT = ROOT / "content"
# These families describe spelling contrasts. They do not assert identical pronunciation.
GROUPS = """
tion sion cion shun
ing ingg eng ine
ful full fel fule
ous oush us ouss
est ist ast este
ness nes niss nuss
ment mant mint munt
igh ie ai ei
tch ch sh th
dge ge dg j
air ear are ere
ear eer ier iar
ai ay ea ei ey
ee ea ie ei ey
oa ow oe ou
oo ou ue ew ui
au aw ou ow
oi oy ui oe
ar er ir ur or
al el il ol ul
an en in on un
le el al ll
ch sh th tch
sh ch zh th
th dh f t
ph f ff gh
ck k c kk
qu kw cw ku
wh w hw h
kn n gn nn
wr r rw rr
ng nk gn nn
mb m mm nb
tion tian shun sion
ble bel bul bl
ly li ley lie
ed id ad et
""".strip().splitlines()
FAMILIES = {}
for group in GROUPS:
    items = group.split()
    for spelling in items:
        if len(spelling) > 1:
            FAMILIES.setdefault(spelling, []).extend(items)
for letter in "bcdfgklmnprstz":
    FAMILIES[letter * 2] = [letter, letter + "e", letter + "h", letter * 2 + "e"]

SINGLES = {}
for group in ("aeiouy", "bpdt", "ckgx", "fvwh", "szcx", "jygi", "mnrl", "tcds", "qkgc", "whvf"):
    for char in group:
        SINGLES.setdefault(char, []).extend(group)
for char in "abcdefghijklmnopqrstuvwxyz":
    SINGLES.setdefault(char, []).extend("aeiourlmnptscdgfhbkyvwxjzq")

def build_cards(word, known, occupied):
    def wrong_word(blanks, choices):
        value = word
        for (start, answer, _), choice in reversed(list(zip(blanks, choices))):
            value = value[:start] + choice + value[start + len(answer):]
        return value != word and value in known

    def card(level, positions):
        # Test the full Cartesian product, including both wrong choices together.
        answers = [[answer] for _, answer, _ in positions]
        for index, (_, answer, pool) in enumerate(positions):
            for option in dict.fromkeys(pool):
                if option == answer:
                    continue
                answers[index].append(option)
                if any(wrong_word(positions, row) for row in itertools.product(*answers)):
                    answers[index].pop()
                if len(answers[index]) == 4:
                    break
            if len(answers[index]) != 4:
                return None
        blanks = [dict(start=start, length=len(answer), answer=answer, options=options,
                       practicePoint=f"{word} 中的 {answer}")
                  for (start, answer, _), options in zip(positions, answers)]
        return dict(id=f"daily-{word}-{level}", word=word, level=level, rulesVersion=2, blanks=blanks)

    letters = [(i, c, SINGLES[c]) for i, c in enumerate(word)]
    # Prefer internal vowels and doubled consonants; leave other letters as context.
    letters.sort(key=lambda p: (not (0 < p[0] < len(word)-1), p[1] not in "aeiou"))
    groups = [(i, text, pool) for i in range(len(word)) for text, pool in FAMILIES.items()
              if word.startswith(text, i) and len(text) < len(word)]
    groups.sort(key=lambda p: (-len(p[1]), p[0]))
    high = ((a, b) for a in groups for b in groups if a[0] + len(a[1]) < b[0])
    pools = {"low": ([p] for p in letters), "medium": ([p] for p in groups if len(p[1]) <= 3),
             "high": high if len(word) >= 6 else ()}
    for level, candidates in pools.items():
        if (word, level) in occupied:
            continue
        for positions in candidates:
            result = card(level, positions)
            if result:
                yield result
                break

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dictionary", type=Path)
    args = parser.parse_args()
    words = [item["word"] for item in json.loads((CONTENT/"daily-words.json").read_text())["words"]]
    legacy = json.loads((CONTENT/"reviewed-rules.json").read_text())["reviewed"]
    occupied = {(v["word"], v["level"]) for v in legacy}
    known = set(args.dictionary.read_text().lower().splitlines()) | set(words)
    # Include common inflections absent from older desk dictionaries.
    for word in tuple(known):
        if not word.isascii() or not word.isalpha():
            continue
        known.update((word+"s", word+"es", word+"ed", word+"ing", word+"er"))
        if word.endswith("e"):
            known.update((word+"d", word[:-1]+"ing"))
        if word.endswith("y"):
            known.update((word[:-1]+"ies", word[:-1]+"ied"))
    variants = [v for w in words for v in build_cards(w, known, occupied)]
    missing = set(words) - {v["word"] for v in variants + legacy}
    if missing:
        raise ValueError(f"No playable card: {sorted(missing)}")
    with (CONTENT/"daily-rules.json").open("w") as output:
        output.write('{"version":2,"reviewed":[\n')
        output.write(",\n".join(json.dumps(v, separators=(",", ":"), ensure_ascii=False) for v in variants))
        output.write('\n]}\n')

if __name__ == "__main__":
    main()
