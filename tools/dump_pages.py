import json, pathlib, sys
root = pathlib.Path(r"C:\Users\22628\Desktop\工程心理学PPT\hw3_learning_agent")
s = (root / "knowledge" / "lectures.js").read_text(encoding="utf-8")
start, end = s.index("["), s.rindex("]")
pages = json.loads(s[start:end+1])
want = sys.argv[1:]
out = []
if want:
    for pg in pages:
        if "%sp%s" % (pg["w"], pg["p"]) in want:
            out.append("=== %s p%s [%s]\n%s\n" % (pg["w"], pg["p"], pg["t"], pg["x"]))
else:
    wk = sys.argv[0] and None
    for pg in pages:
        if pg["w"] == "W7":
            out.append("%sp%s  %s" % (pg["w"], pg["p"], pg["t"]))
(root / "tools" / "dump.txt").write_text("\n".join(out), encoding="utf-8")
print("ok", len(out))
