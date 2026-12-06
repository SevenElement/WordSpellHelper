import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "import_words.py"


def entry(word, meaning=""):
    return {"word": word, "meaning": meaning}


class ImportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.bank = self.root / "content" / "school-words.json"
        self.bank.parent.mkdir()
        self.save([entry("apple", "苹果")])

    def save(self, words):
        self.bank.write_text(json.dumps({"schemaVersion": 1, "words": words}), encoding="utf-8")

    def invoke(self, raw):
        return subprocess.run([sys.executable, str(SCRIPT)], cwd=self.root, input=raw,
                              text=True, capture_output=True)

    def test_append_keeps_old_meaning_and_repeated_run_is_a_noop(self):
        batch = json.dumps([entry("Apple", "其他"), entry("  RECEIVE  ", "收到"), entry("receive")])
        result = self.invoke(batch)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"added": 1, "duplicates": 2, "total": 2})
        self.assertEqual(json.loads(self.bank.read_text())["words"],
                         [entry("apple", "苹果"), entry("receive", "收到")])
        before = self.bank.stat().st_mtime_ns
        again = self.invoke(batch)
        self.assertEqual(json.loads(again.stdout), {"added": 0, "duplicates": 3, "total": 2})
        self.assertEqual(before, self.bank.stat().st_mtime_ns)

    def test_bad_entry_or_json_rejects_whole_batch(self):
        original = self.bank.read_bytes()
        for raw in ["{", "{}", json.dumps([entry("pear"), entry("ice cream")]),
                    json.dumps([entry("s?e")]), json.dumps([{"word": "apple", "meaning": 123}]),
                    json.dumps([{"word": "pear", "nickname": "小王"}]), json.dumps([entry("ice", "cream")])]:
            with self.subTest(raw=raw):
                result = self.invoke(raw)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertTrue(result.stderr)
                self.assertEqual(original, self.bank.read_bytes())

    def test_invalid_existing_data_stays_intact(self):
        for document in ['{"schemaVersion": 2, "words": []}', 'broken',
                         json.dumps({"schemaVersion": 1, "words": [entry("apple"), entry("apple")]})]:
            self.bank.write_text(document, encoding="utf-8")
            result = self.invoke(json.dumps([entry("pear")]))
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertEqual(self.bank.read_text(), document)

    def test_existing_entry_may_omit_meaning(self):
        self.save([{"word": "apple"}])
        result = self.invoke(json.dumps([entry("pear")]))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.bank.read_text())["words"], [{"word": "apple"}, entry("pear")])

    def test_optional_meaning_and_utf8_bom(self):
        result = self.invoke('\ufeff' + json.dumps([{"word": "pear"}]))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(self.bank.read_text())["words"][-1], entry("pear"))

    def test_overlapping_writes_never_lose_a_successful_import(self):
        processes = [subprocess.Popen([sys.executable, str(SCRIPT)], cwd=self.root,
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                      text=True) for _ in range(2)]
        for process, word in zip(processes, ["orange", "pear"]):
            process.stdin.write(json.dumps([entry(word)]))
            process.stdin.close()
        for process in processes:
            process.wait(timeout=10)
            try:
                self.assertEqual(process.returncode, 0, process.stderr.read())
            finally:
                process.stdout.close()
                process.stderr.close()
        self.assertEqual({w["word"] for w in json.loads(self.bank.read_text())["words"]},
                         {"apple", "orange", "pear"})


if __name__ == "__main__":
    unittest.main()
