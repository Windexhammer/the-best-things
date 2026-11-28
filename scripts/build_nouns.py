"""Build the noun list for The Best Things.

Pipeline
1. Count word frequencies in Australian web text: the Leipzig Corpora
   Collection eng-au_web corpora (2020 and 2002 editions, 1M sentences each,
   about 45 million words; CC BY 4.0). Each edition is normalised to
   per-million counts and the two are averaged, so neither dominates.
   Words seen mostly capitalised (names, brands, places) are dropped.
2. Keep words that WordNet (Princeton WordNet 3.0 licence) knows mainly as
   common nouns, judged by SemCor sense counts. Plurals fold into the
   singular, verb forms ("making"), adjectives ("current"), function words
   and first names are dropped.
3. Respell to Australian English (colour, tyre, mum, ...) and merge the
   frequencies of both spellings.
4. Add a hand-curated list of everyday Australian nouns (data/au_nouns.txt)
   that global frequency lists under-weight.
5. Drop slurs listed in data/blocklist.txt (rude and grim words stay).

Output: public/nouns.json -> [{"id": 0, "w": "dog", "c": "animal"}, ...]
sorted most common first. Ids are permanent once votes exist: by default the
script only appends new words to an existing list. Use --rebuild to start over.

Usage:  NLTK_DATA=/path/to/nltk_data python3 scripts/build_nouns.py [--size N]
NLTK_DATA must contain corpora/wordnet.zip and corpora/names.zip. The Leipzig
archives (~450 MB) download to ~/.cache/leipzig on first run (override with
LEIPZIG_DIR).
"""
import argparse
import json
import os
import re
import sys
import tarfile
import urllib.request
from collections import defaultdict

from nltk.corpus import names as nltk_names
from nltk.corpus import wordnet as wn
from spacy.lang.en.stop_words import STOP_WORDS

LEIPZIG_URL = "https://downloads.wortschatz-leipzig.de/corpora/{}.tar.gz"
CORPORA = ["eng-au_web_2020_1M", "eng-au_web_2002_1M"]
LEIPZIG_DIR = os.environ.get("LEIPZIG_DIR", os.path.expanduser("~/.cache/leipzig"))

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")

# US -> Australian spellings for nouns that differ.
AU_SPELLING = {
    "color": "colour", "flavor": "flavour", "honor": "honour", "neighbor": "neighbour",
    "humor": "humour", "favor": "favour", "behavior": "behaviour", "harbor": "harbour",
    "rumor": "rumour", "odor": "odour", "vapor": "vapour", "armor": "armour",
    "parlor": "parlour", "endeavor": "endeavour", "vigor": "vigour", "glamor": "glamour",
    "neighborhood": "neighbourhood", "center": "centre", "theater": "theatre",
    "fiber": "fibre", "liter": "litre", "kilometer": "kilometre",
    "centimeter": "centimetre", "millimeter": "millimetre", "catalog": "catalogue",
    "dialog": "dialogue", "defense": "defence", "offense": "offence", "tire": "tyre",
    "aluminum": "aluminium", "mom": "mum", "jewelry": "jewellery", "pajamas": "pyjamas",
    "gray": "grey", "plow": "plough", "mold": "mould", "donut": "doughnut",
    "skeptic": "sceptic", "sulfur": "sulphur", "yogurt": "yoghurt",
    "airplane": "aeroplane", "organization": "organisation",
    "civilization": "civilisation", "anesthesia": "anaesthesia",
    "pediatrician": "paediatrician", "maneuver": "manoeuvre", "traveler": "traveller",
    "jeweler": "jeweller", "counselor": "counsellor", "tumor": "tumour",
    "mustache": "moustache", "favorite": "favourite", "omelet": "omelette", "cozy": "cosy",
}
AU_SPELLING.update({"pajama": "pyjama", "laborer": "labourer", "scepter": "sceptre",
                    "caliber": "calibre", "luster": "lustre", "saber": "sabre",
                    "specter": "spectre", "maneuver": "manoeuvre", "pediatrics": "paediatrics",
                    "leukemia": "leukaemia", "anemia": "anaemia", "edema": "oedema",
                    "fetus": "foetus", "esophagus": "oesophagus", "estrogen": "oestrogen",
                    "archeology": "archaeology", "encyclopedia": "encyclopaedia",
                    "glamor": "glamour", "savior": "saviour", "rancor": "rancour",
                    "clamor": "clamour", "valor": "valour", "fervor": "fervour",
                    "splendor": "splendour", "candor": "candour", "tumor": "tumour",
                    "woolen": "woollen", "marvel": "marvel", "plowman": "ploughman"})


def au_spell(word):
    if word in AU_SPELLING:
        return AU_SPELLING[word]
    for us, au in (("ization", "isation"), ("izer", "iser")):
        if word.endswith(us):
            return word[: -len(us)] + au
    return word


AU_TO_US = {v: k for k, v in AU_SPELLING.items()}


def us_spell(word):
    if word in AU_TO_US:
        return AU_TO_US[word]
    for au, us in (("isation", "ization"), ("iser", "izer")):
        if word.endswith(au) and wn.synsets(word[: -len(au)] + us):
            return word[: -len(au)] + us
    return word

EXTRA_STOP = set("""
thing things way lot bit kind sort type part side end number case point fact
place time year day week month today tomorrow yesterday tonight morning
yes okay ok hey hello thanks thank please etc vs mr mrs ms dr st co inc ltd jr
sr th nd rd am pm lol omg wtf idk btw fyi tbh imo ya yeah http https www com
org net html php pdf jpg png gif url self will despite plus percent cent pas playing via whilst amongst ago
""".split())
STOP = set(STOP_WORDS) | EXTRA_STOP

# Words whose plural form is the thing itself.
PLURAL_THINGS = {"news", "glasses", "jeans", "pants", "shorts", "scissors", "pyjamas",
                 "thongs", "chips", "lollies", "sunnies", "boardies", "pokies",
                 "clothes", "stairs", "goggles", "headphones", "earphones", "binoculars",
                 "fireworks", "noodles", "sweets", "olympics", "suds", "physics",
                 "mathematics", "economics", "politics", "athletics", "gymnastics"}

SHORT_OK = {"tv", "ute", "emu", "ox", "pie", "tea", "egg", "sun", "sea", "sky", "car",
            "bus", "cat", "dog", "pig", "cow", "bee", "ant", "owl", "fox", "bat",
            "hat", "cup", "pen", "map", "bed", "box", "key", "art", "war", "gym",
            "ice", "oil", "gin", "rum", "jam", "nut", "pea", "fig", "toe", "arm",
            "leg", "ear", "eye", "lip", "jaw", "rib", "hip", "app", "dvd", "atm",
            "pub", "inn", "zoo", "spa", "ski", "net", "web", "ink", "mud", "fog",
            "god", "mum", "dad", "kid", "boy", "job", "law", "tax", "toy", "gas",
            "sex", "bar", "bag", "bin", "fan", "gun", "hut", "ham", "jet", "kit",
            "lab", "mat", "mug", "pan", "pot", "rug", "saw", "tie", "van", "wig",
            "yak", "elk", "eel", "cod", "hen", "ram", "pup", "cub", "tub", "axe"}


def corpus_counts(name):
    """{word: (count of all casings, count in lower case)} from a Leipzig corpus."""
    os.makedirs(LEIPZIG_DIR, exist_ok=True)
    archive = os.path.join(LEIPZIG_DIR, name + ".tar.gz")
    if not os.path.exists(archive):
        print(f"downloading {name} ...", file=sys.stderr)
        urllib.request.urlretrieve(LEIPZIG_URL.format(name), archive + ".part")
        os.replace(archive + ".part", archive)
    counts = defaultdict(lambda: [0, 0])
    with tarfile.open(archive) as tar:
        member = next(m for m in tar.getmembers() if m.name.endswith("-words.txt"))
        for raw in tar.extractfile(member):
            parts = raw.decode("utf-8", "replace").rstrip("\n").split("\t")
            if len(parts) < 3 or not parts[2].isdigit():
                continue
            word, n = parts[1], int(parts[2])
            low = word.lower()
            if not re.fullmatch(r"[a-z]+", low):
                continue  # punctuation, numbers, multi-word entries
            counts[low][0] += n
            if word == low:
                counts[low][1] += n
    return counts


class Freq:
    """Australian web frequencies: mean per-million rate across the corpora."""

    def __init__(self, names):
        self.rate = defaultdict(float)
        self.lower = defaultdict(float)
        for name in names:
            counts = corpus_counts(name)
            total = sum(c for c, _ in counts.values())
            for w, (c, lc) in counts.items():
                self.rate[w] += 1e6 * c / total / len(names)
                self.lower[w] += 1e6 * lc / total / len(names)

    def __call__(self, word):
        return self.rate.get(word, 0.0)

    def mostly_capitalised(self, word):
        r = self.rate.get(word, 0.0)
        return r > 0 and self.lower.get(word, 0.0) < 0.25 * r

    def top(self, n):
        return sorted(self.rate, key=self.rate.get, reverse=True)[:n]


FREQ = None  # set in main()


def load_lines(name, keep_case=False):
    path = os.path.join(DATA, name)
    if not os.path.exists(path):
        return []
    out = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.split("#", 1)[0].strip()
            if line:
                out.append(line if keep_case else line.lower())
    return out


def pos_counts(word):
    """SemCor usage counts and synset counts per part of speech for this lemma."""
    counts, nsyn = defaultdict(int), defaultdict(int)
    for s in wn.synsets(word):
        p = "a" if s.pos() == "s" else s.pos()
        nsyn[p] += 1
        for lem in s.lemmas():
            if lem.name().lower() == word:
                counts[p] += lem.count()
    return counts, nsyn


def is_proper(word):
    syns = wn.synsets(word, pos=wn.NOUN)
    common = [s for s in syns if not s.instance_hypernyms()]
    if not common:
        return True
    top = syns[0]
    lemma_names = [l.name() for l in top.lemmas() if l.name().lower() == word]
    return bool(lemma_names) and all(n[0].isupper() for n in lemma_names)


def noun_category(word):
    syns = [s for s in wn.synsets(word, pos=wn.NOUN) if not s.instance_hypernyms()]
    return syns[0].lexname().split(".", 1)[1] if syns else "other"


# Nouns WordNet's verb counts unfairly sink ("tire" the verb outvotes "tyre").
FORCE_NOUN = {"tire", "harbor", "kerb", "storey", "cheque", "plow", "mold"}


def mostly_noun(word, first_names):
    if word in FORCE_NOUN:
        return True
    counts, nsyn = pos_counts(word)
    total = sum(counts.values())
    if nsyn["n"] == 0:
        return False
    if word in first_names and counts["n"] < 5:
        return False  # "john", "dale", "kitty"
    if total >= 5:
        if counts["n"] / total < 0.6:
            return False
        if counts["a"] > 0.4 * counts["n"]:  # "current", "female", "past"
            return False
    else:
        if counts["a"] >= max(counts["n"], 1):  # "voluntary", "interim"
            return False
        if nsyn["n"] < nsyn["v"] + nsyn["a"] + nsyn["r"]:
            return False
    # Gerunds: "making", "playing" are mostly verbs; "building", "wedding" are things.
    if word.endswith("ing"):
        base = wn.morphy(word, wn.VERB)
        if base and base != word and counts["n"] < 25:
            if FREQ(base) > 3 * FREQ(word):
                return False
    return True


def us_variants(w):
    """US spellings WordNet may know for an Australian-spelt token ("tyres" -> "tires")."""
    out = []
    for stem, suffix in ((w, ""), (w[:-1], "s"), (w[:-2], "es")):
        if stem in AU_TO_US:
            out.append(AU_TO_US[stem] + suffix)
    for au, us in (("isation", "ization"), ("iser", "izer"), ("our", "or"), ("tre", "ter"),
                   ("tres", "ters"), ("ae", "e"), ("oe", "e"), ("ll", "l")):
        if au in w:
            out.append(w.replace(au, us))
    return out


def to_lemma(w):
    lemma = _to_lemma(w)
    if lemma:
        return lemma
    for v in us_variants(w):
        lemma = _to_lemma(v)
        if lemma:
            return lemma  # au_spell() turns it back into the Australian form
    return None


def _to_lemma(w):
    if w in PLURAL_THINGS:
        return w
    cands = [c for c in wn._morphy(w, wn.NOUN) if c != w]
    if cands and w.endswith("s"):
        return min(cands, key=len)  # "eyes" -> "eye", "hours" -> "hour"
    lemma = wn.morphy(w, wn.NOUN)
    return lemma


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", type=int, default=20000, help="nouns from the frequency list")
    ap.add_argument("--pool", type=int, default=1000000, help="top-N words to scan")
    ap.add_argument("--rebuild", action="store_true", help="renumber from scratch")
    ap.add_argument("--min-count", type=float, default=0.02,
                    help="drop words rarer than this many per million (0.02 = seen once)")
    args = ap.parse_args()

    global FREQ
    FREQ = Freq(CORPORA)

    blocked = set(load_lines("blocklist.txt"))
    au_nouns = load_lines("au_nouns.txt", keep_case=True)
    first_names = {n.lower() for n in nltk_names.words()}

    freq = defaultdict(float)
    for w in FREQ.top(args.pool):
        if FREQ(w) < args.min_count:
            break
        if w in STOP or w in blocked or FREQ.mostly_capitalised(w):
            continue
        if len(w) <= 3 and w not in SHORT_OK:
            continue
        lemma = to_lemma(w)
        if not lemma or not re.fullmatch(r"[a-z]+", lemma):
            continue
        lemma = au_spell(lemma)
        freq[lemma] += FREQ(w)

    kept = {}
    for lemma, f in freq.items():
        if lemma in STOP or lemma in blocked:
            continue
        probe = us_spell(lemma)  # WordNet uses US spellings
        if is_proper(probe) or not mostly_noun(probe, first_names):
            continue
        kept[lemma] = (f, noun_category(probe))

    ranked = sorted(kept.items(), key=lambda kv: -kv[1][0])[: args.size]
    words = {w for w, _ in ranked}

    # Curated Australian nouns: always included, slotted in by frequency.
    # Rare and multi-word items are placed as if they were about the 1,500th
    # most common noun, so they turn up early in voting.
    floor = ranked[min(1500, len(ranked)) - 1][1][0]
    index = {w: i for i, (w, _) in enumerate(ranked)}
    for disp in au_nouns:
        key = disp.lower()
        if key in blocked:
            continue
        if key in index:  # already common: just make sure it shows up early
            i = index[key]
            ranked[i] = (ranked[i][0], (max(ranked[i][1][0], floor), "australiana"))
            continue
        single = re.fullmatch(r"[a-z]+", key) is not None
        f = min(max(FREQ(key), floor), 3 * floor) if single else floor
        ranked.append((disp, (f, "australiana")))
        index[key] = len(ranked) - 1
    ranked.sort(key=lambda kv: -kv[1][0])

    out_path = os.path.join(ROOT, "public", "nouns.json")
    if os.path.exists(out_path) and not args.rebuild:
        old = json.load(open(out_path, encoding="utf-8"))
        old_keys = {o["w"].lower() for o in old}
        next_id = max(o["id"] for o in old) + 1
        new = [(w, c) for w, (_, c) in ranked if w.lower() not in old_keys]
        items = old + [{"id": next_id + i, "w": w, "c": c} for i, (w, c) in enumerate(new)]
        print(f"kept {len(old)} existing ids, appended {len(new)}", file=sys.stderr)
    else:
        items = [{"id": i, "w": w, "c": c} for i, (w, (_, c)) in enumerate(ranked)]
    items = [o for o in items if o["w"].lower() not in blocked]

    with open(out_path, "w", encoding="utf-8") as f:
        f.write("[\n" + ",\n".join(json.dumps(o, ensure_ascii=False) for o in items) + "\n]\n")
    print(f"wrote {len(items)} nouns to {out_path}", file=sys.stderr)


if __name__ == "__main__":
    main()
