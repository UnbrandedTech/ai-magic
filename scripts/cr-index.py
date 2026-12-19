"""Builds data/cr-index.json from the Comprehensive Rules.  Usage: pdftotext MagicCompRules.pdf cr.txt && python3 scripts/cr-index.py cr.txt
Only rule numbers and section titles are kept, never the rule text, which is Wizards of the Coast's."""
import json, re, sys
lines = open(sys.argv[1], encoding='utf8').read().replace('\f', '').split('\n')  # a form feed starts each page
start = [i for i, l in enumerate(lines) if l.strip() == '100. General'][-1]
titles, subs, named = {}, {}, {}
for l in lines[start:]:
    if l.strip() == 'Glossary': break
    if (m := re.match(r'^(\d{3})\. (.+)', l)) and m.group(2).strip()[-1] not in '.)': titles.setdefault(m.group(1), m.group(2).strip())  # first hit is the heading; later ones are wrapped cross-references
    elif m := re.match(r'^((\d{3})\.\d+[a-z]?)\.? (.*)', l):
        subs.setdefault(m.group(2), {})[m.group(1)] = 1  # a dict, so wrapped cross-references do not count twice
        if m.group(2) in ('701', '702') and re.fullmatch(r'\d{3}\.\d+', m.group(1)) and len(m.group(3)) < 60: named.setdefault(m.group(1), m.group(3).strip())
json.dump({'rules': {k: {'title': v, 'subrules': list(subs.get(k, {}))} for k, v in sorted(titles.items())}, 'keywords': named}, open('data/cr-index.json', 'w'), indent=0)
print(len(titles), 'rules,', sum(len(v) for v in subs.values()), 'subrules,', len(named), 'keyword entries')
