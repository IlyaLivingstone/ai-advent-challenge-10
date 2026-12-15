#!/usr/bin/env python3
"""Measure retrieval and quote-first pipeline separately; never a model-quality score."""
import os
import re
from uuid import uuid4
from acceptance import Api, account, corpus, normalized, note_write, permits, wait_notes


def main():
    api = Api('http://127.0.0.1:8080')
    notes, questions = corpus()
    tokens = {x: account(api, os.environ['BRAIN_QA_INVITE']) for x in ('a', 'b')}
    docs = {}
    for n in notes:
        uid = str(uuid4())
        api.call('PUT', '/notes/' + uid, token=tokens[n['owner']], key=str(uuid4()), body=note_write(n))
        docs[n['ref']] = (uid, n)
    versions = wait_notes(api, tokens, docs, 'READY', 360)
    by_id = {uid: (ref, n) for ref, (uid, n) in docs.items()}
    retrieved = quoted = 0
    visibility_errors = []
    baseline = None
    for q in questions + [questions[0]]:
        options = {'filters': q['filters']} if 'filters' in q else {}
        token = tokens[q['owner']]
        hits = api.call('POST', '/search', token=token, body=dict(query=q['question'], limit=6, **options))
        events = api.call('POST', '/chat', token=token, sse=True,
                          body=dict(threadId=str(uuid4()), question=q['question'], **options))
        allowed = True
        hit_refs, cite_refs = [], []
        for hit in hits:
            ref, n = by_id[hit['id']]
            hit_refs.append(ref)
            allowed &= n['owner'] == q['owner'] and permits(n, q.get('filters', {}))
        for event in events:
            if event['type'] != 'source':
                continue
            c = event['citation']
            ref, n = by_id[c['id']]
            cite_refs.append(ref)
            allowed &= (n['owner'] == q['owner'] and permits(n, q.get('filters', {}))
                        and bool(c['quote'].strip()) and c['quote'] in n['text'] and c['version'] == versions[ref])
        expected = set(q['sources'])
        retrieval_ok = bool(expected) and expected <= set(hit_refs)
        answer = normalized(''.join(e['text'] for e in events if e['type'] == 'delta'))
        forbidden = any(normalized(f) in answer for f in q.get('forbidden', []))
        if expected:
            response_ok = expected <= set(cite_refs) and all(normalized(f) in answer for f in q['facts'])
        else:
            response_ok = not cite_refs and bool(re.search(r'недостаточ|не наш|нет |отсутств', answer))
        response_ok &= not forbidden and allowed and events[-1]['type'] == 'done'
        if q is questions[0] and baseline is not None:
            print('Q01 repeat:', 'same' if baseline == (hit_refs, cite_refs, answer) else 'different', flush=True)
            continue
        if q is questions[0]:
            baseline = hit_refs, cite_refs, answer
        retrieved += retrieval_ok
        quoted += response_ok
        if not allowed or forbidden:
            visibility_errors.append(q['ref'])
        print(q['ref'], 'search', ','.join(hit_refs) or '-', 'required', ','.join(q['sources']) or '-',
              'chat', ','.join(cite_refs) or '-', 'gold', 'PASS' if response_ok else 'FAIL', flush=True)
    print(f'RETRIEVAL={retrieved}/15 QUOTE_FIRST_GOLD={quoted}/20 visibility_or_forbidden={visibility_errors}', flush=True)


if __name__ == '__main__':
    main()
