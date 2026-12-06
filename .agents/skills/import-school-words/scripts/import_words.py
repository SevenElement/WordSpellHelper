"""从项目根目录运行。标准输入为候选词 JSON 数组，结果为一行统计。"""
import fcntl
import json
import os
from pathlib import Path
import re
import sys
import tempfile


BANK = Path("content/school-words.json")


def read_entry(raw, location):
    if not isinstance(raw, dict) or "word" not in raw or set(raw) - {"word", "meaning"}:
        raise ValueError(f"{location} 应包含 word 和可选的 meaning")
    word = raw["word"]
    if not isinstance(word, str) or not re.fullmatch(r"[A-Za-z]+", word.strip()):
        raise ValueError(f"{location} 需要一个仅由英文字母组成的单词")
    meaning = raw.get("meaning", "")
    if not isinstance(meaning, str) or "\n" in meaning or "\r" in meaning:
        raise ValueError(f"{location} 的释义应为单行文字")
    meaning = meaning.strip()
    if meaning and not re.search(r"[\u3400-\u9fff]", meaning):
        raise ValueError(f"{location} 的释义应包含中文，可留空")
    return {"word": word.strip().lower(), "meaning": meaning}


def read_bank():
    data = json.loads(BANK.read_text(encoding="utf-8"))
    if (not isinstance(data, dict) or set(data) != {"schemaVersion", "words"}
            or type(data["schemaVersion"]) is not int or data["schemaVersion"] != 1
            or not isinstance(data["words"], list)):
        raise ValueError("现有词库的格式或版本无法读取，已保留原文件")
    known = set()
    for i, item in enumerate(data["words"], 1):
        parsed = read_entry(item, f"词库第 {i} 项")
        if item["word"] != parsed["word"] or item.get("meaning", "") != parsed["meaning"] or parsed["word"] in known:
            raise ValueError(f"词库第 {i} 项存在格式问题或重复拼写，已保留原文件")
        known.add(parsed["word"])
    return data, known


def write_bank(data):
    content = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    with tempfile.NamedTemporaryFile(dir=BANK.parent, mode="w", encoding="utf-8", delete=False) as temp:
        temp_path = Path(temp.name)
        try:
            temp.write(content)
            temp.flush()
            os.fsync(temp.fileno())
            os.chmod(temp_path, BANK.stat().st_mode & 0o777)
            os.replace(temp_path, BANK)
        finally:
            temp_path.unlink(missing_ok=True)


def main():
    incoming = json.loads(sys.stdin.buffer.read().decode("utf-8-sig"))
    if not isinstance(incoming, list):
        raise ValueError("输入应为 JSON 数组")
    batch = [read_entry(item, f"输入第 {i} 项") for i, item in enumerate(incoming, 1)]
    # 锁目录使多次导入依次读取最新文件。原子替换词库文件后锁仍有效。
    directory = os.open(BANK.parent, os.O_RDONLY)
    try:
        fcntl.flock(directory, fcntl.LOCK_EX)
        data, known = read_bank()
        added = 0
        for entry in batch:
            word = entry["word"]
            if word not in known:
                known.add(word)
                data["words"].append(entry)
                added += 1
        if added:
            write_bank(data)
        print(json.dumps({"added": added, "duplicates": len(batch) - added, "total": len(known)}))
    finally:
        os.close(directory)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as exc:
        print(f"导入失败：{exc}", file=sys.stderr)
        sys.exit(1)
