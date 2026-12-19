"""Add word frequency and plural display forms to public/nouns.json.

For each noun this adds:
  "f": how often it appears in Australian web text, per million words
       (singular and plural uses together), from the same Leipzig eng-au_web
       corpora as build_nouns.py. The site picks words in proportion to a
       damped version of this, so common words come up more often.
  "p": the plural to show on screen ("bridges"), only when it differs from
       "w". Mass nouns ("information", "rice") keep their singular.

Ids and "w" are never changed, so votes and personal rankings carry over.
Plural choice is driven by the corpus: a candidate plural only wins if it is
used often enough as a noun (verb uses like "he loves" are discounted).
Overrides live in data/plurals.txt ("word<TAB>display", display "-" keeps the
singular).

Usage:  python3 scripts/annotate_nouns.py    (needs: pip install inflect)
"""
import json
import os
import re
import sys
import tarfile
from collections import defaultdict

import inflect

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LEIPZIG_DIR = os.environ.get("LEIPZIG_DIR", os.path.expanduser("~/.cache/leipzig"))
CORPORA = ["eng-au_web_2020_1M", "eng-au_web_2002_1M"]
OUT = os.path.join(ROOT, "public", "nouns.json")

# A plural must be at least this share of noun uses for a word to show as plural.
MIN_PLURAL_SHARE = 0.08
# Below this many corpus sightings (singular + plural) we fall back to category.
MIN_EVIDENCE = 8
COUNTABLE = {"animal", "artifact", "person", "plant", "object", "body", "location",
             "event", "group", "shape", "australiana"}
# A plural right after these is probably a verb ("she loves", "it works").
VERB_CUES = set("he she it who which that this what there where everyone everybody "
                "someone somebody nobody anyone anybody one".split())
TOKEN = re.compile(r"[a-z]+")

eng = inflect.engine()


def candidates(word):
    out = set()
    p = eng.plural_noun(word)
    if p and p != word:
        out.add(p)
    out.add(word + "s")
    if re.search(r"(s|x|z|ch|sh|o)$", word):
        out.add(word + "es")
    if re.search(r"[^aeiou]y$", word):
        out.add(word[:-1] + "ies")
    if word.endswith("f"):
        out.add(word[:-1] + "ves")
    if word.endswith("fe"):
        out.add(word[:-2] + "ves")
    out.discard(word)
    if word.endswith("s"):
        out.discard(word + "s")  # "togs" is already plural, never "togss"
    return out


def scan(names, targets):
    """Per-million rates: all uses, and uses that don't look like verbs."""
    rate = defaultdict(float)
    noun_rate = defaultdict(float)
    for name in names:
        archive = os.path.join(LEIPZIG_DIR, name + ".tar.gz")
        if not os.path.exists(archive):
            sys.exit(f"missing {archive}: run build_nouns.py once to download it")
        total = 0
        count = defaultdict(int)
        noun = defaultdict(int)
        with tarfile.open(archive) as tar:
            member = next(m for m in tar.getmembers() if m.name.endswith("-sentences.txt"))
            for raw in tar.extractfile(member):
                line = raw.decode("utf-8", "replace").split("\t", 1)[-1].lower()
                toks = TOKEN.findall(line)
                total += len(toks)
                prev = ""
                for t in toks:
                    if t in targets:
                        count[t] += 1
                        if prev not in VERB_CUES:
                            noun[t] += 1
                    prev = t
        print(f"{name}: {total:,} tokens", file=sys.stderr)
        for w, n in count.items():
            rate[w] += 1e6 * n / total / len(names)
            noun_rate[w] += 1e6 * noun[w] / total / len(names)
    return rate, noun_rate, 1e6 / total / len(names)


def load_overrides():
    path = os.path.join(ROOT, "data", "plurals.txt")
    out = {}
    if os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            line = line.split("#", 1)[0].rstrip()
            if "\t" in line:
                w, p = line.split("\t", 1)
                out[w.strip()] = p.strip()
    return out


def main():
    nouns = json.load(open(OUT, encoding="utf-8"))
    overrides = load_overrides()
    cands = {}
    targets = set()
    for n in nouns:
        key = n["w"].lower()
        if re.fullmatch(r"[a-z]+", key):
            cands[n["id"]] = candidates(key)
            targets.add(key)
            targets |= cands[n["id"]]
    rate, noun_rate, one = scan(CORPORA, targets)

    words = {n["w"].lower() for n in nouns}
    plural_n = 0
    for n in nouns:
        w = n["w"]
        key = w.lower()
        n.pop("p", None)
        if n["id"] in cands:
            sing = rate.get(key, 0.0)
            # Most used as a noun; on a tie (rare words), inflect's own plural.
            default = eng.plural_noun(key)
            best = max(sorted(cands[n["id"]]), key=lambda c: (noun_rate.get(c, 0.0), c == default),
                       default=None)
            pl = noun_rate.get(best, 0.0) if best else 0.0
            n["f"] = sing + pl
            if w in overrides:
                p = overrides[w]
            elif w != key:  # capitalised: brands, acronyms
                p = w
            elif (sing + pl) / one < MIN_EVIDENCE:
                # Too rare to tell: pluralise things, but leave words already
                # ending in s ("togs", "uggs") and abstract nouns alone.
                p = best if n["c"] in COUNTABLE and best and not key.endswith("s") else w
            else:
                p = best if pl / (sing + pl) >= MIN_PLURAL_SHARE else w
        else:  # multi-word and hyphenated items
            n["f"] = 0.0
            if w in overrides:
                p = overrides[w]
            elif w == key:
                head, sep, last = re.match(r"(.*)([ -])([^ -]+)$", w).groups()
                p = head + sep + eng.plural_noun(last)
            else:
                p = w
        # Keep the singular when the plural is a different entry ("glass" vs "glasses").
        if p and p != "-" and p != w and p.lower() not in words:
            n["p"] = p
            plural_n += 1

    # Curated Australian nouns were placed as if about the 1,500th most common
    # noun; keep that so they still turn up often.
    by_freq = sorted((n["f"] for n in nouns), reverse=True)
    floor = by_freq[min(1500, len(by_freq)) - 1]
    for n in nouns:
        if n["c"] == "australiana":
            n["f"] = max(n["f"], floor)
        n["f"] = float(f"{max(n['f'], one):.3g}")

    with open(OUT, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join(json.dumps(o, ensure_ascii=False) for o in nouns) + "\n]\n")
    print(f"wrote {len(nouns)} nouns, {plural_n} shown as plurals", file=sys.stderr)


if __name__ == "__main__":
    main()
