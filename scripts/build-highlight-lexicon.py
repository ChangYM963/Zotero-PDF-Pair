"""Build the offline alignment lookup from the official CC-CEDICT gzip export."""
import gzip
import hashlib
import re
import sys
from collections import defaultdict
from pathlib import Path

root = Path(__file__).resolve().parents[1]
archive = Path(sys.argv[1])
words = defaultdict(set)
for line in gzip.decompress(archive.read_bytes()).decode("utf-8-sig").splitlines():
    if not line or line.startswith("#"):
        continue
    traditional, simplified, rest = line.split(" ", 2)
    if not re.fullmatch(r"[\u3400-\u9fff]{1,8}", simplified):
        continue
    glosses = rest.partition(" /")[2]
    for gloss in re.split(r"[/;]", re.sub(r"\([^()]*\)", "", glosses)):
        gloss = re.sub(r"^(?:to |an? |the )", "", gloss.strip().lower())
        if re.fullmatch(r"[a-z]+(?: [a-z]+){0,3}", gloss):
            words[simplified].add(gloss)
            if traditional != simplified and re.fullmatch(r"[\u3400-\u9fff]{1,8}", traditional):
                words[traditional].add(gloss)

# In quantitative writing 规模 has the English sense "size" (e.g. instance
# size). Keep its ordinary CC-CEDICT senses and both writing systems.
for term in ("规模", "規模"):
    words[term].add("size")

dest = root / "addon/content/highlight-lexicon.tsv"
with dest.open("w", encoding="utf-8", newline="\n") as out:
    for term, glosses in sorted(words.items()):
        out.write(term + "\t" + "|".join(sorted(glosses)) + "\n")
print(len(words), "entries; input SHA-256:", hashlib.sha256(archive.read_bytes()).hexdigest())
