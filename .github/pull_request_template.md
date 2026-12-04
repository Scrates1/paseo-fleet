## Summary

- What changed and why?

## Verification Checklist

- [ ] `python3 scripts/check_privacy.py --repo . --include-untracked` passes with 0 findings
- [ ] `node scripts/sync-embedded-sync-py.mjs --check` passes
- [ ] `python3 -B -m unittest discover -s tests -p "test_*.py"` passes
- [ ] `node --experimental-strip-types --test plugin/tests/*.test.ts` passes
- [ ] `git diff --check` is clean
- [ ] Updated docs (`README.md`, `README_zh.md`, `docs/`, `CHANGELOG.md`) if user-facing behavior changed
