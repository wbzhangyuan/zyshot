"""将 ECDICT 基础版单词和音标按首字母分块压缩。输入为上游 ecdict.csv。"""
import csv
import hashlib
import pathlib
import re
import struct
import sys
import zlib

source = pathlib.Path(sys.argv[1])
print("ECDICT https://github.com/skywind3000/ECDICT · SHA256", hashlib.sha256(source.read_bytes()).hexdigest())
words = {}
with source.open(encoding="utf-8-sig", newline="") as f:
    for row in csv.DictReader(f):
        key = row["word"].lower()
        if not re.fullmatch("[a-z]+(?:[-'][a-z]+)*", key) or not row["translation"].strip():
            continue
        entry = "\t".join([key, row["phonetic"].strip(), row["translation"].strip()])
        if key not in words or key == row["word"]:
            words[key] = entry.replace("\n", "\\n").replace("\r", "")
# 前两字母定位，短词第二位为 0，查询时只解压对应小块。
groups = [[] for _ in range(26 * 27)]
for word in sorted(words):
    second = ord(word[1]) - 96 if len(word) > 1 and word[1].isalpha() else 0
    groups[(ord(word[0]) - 97) * 27 + second].append(words[word])
body = bytearray()
index = [0]
for group in groups:
    body.extend(zlib.compress("\n".join(group).encode(), 9))
    index.append(len(body))
path = pathlib.Path(__file__).resolve().parents[1] / "assets/translation/ecdict.bin"
path.write_bytes(struct.pack("<703I", *index) + body)
print(len(words), path.stat().st_size)
