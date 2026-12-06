"""Export usage retries reuse ids and never block download flows; no live writes."""
import os
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(args=['--no-sandbox'])
    page = browser.new_page()
    calls = []
    def record(route):
        calls.append(route.request.post_data_json)
        route.fulfill(status=503 if len(calls) == 1 else 201, json={'recorded': len(calls) != 1})
    page.route('**/api/account/exports', record)
    page.goto('http://localhost:' + os.environ.get('APP_PORT', '3001'))
    page.evaluate("async () => { const m = await import('/src/lib/account.ts'); await m.recordLabelExport(7, 'PDF'); }")
    assert len(calls) == 2 and calls[0] == calls[1], calls
    assert calls[0]['labelCount'] == 7 and calls[0]['format'] == 'PDF'
    page.unroute('**/api/account/exports', record)
    page.route('**/api/account/exports', lambda route: route.fulfill(status=401, json={'detail': 'Sign in required'}))
    page.evaluate("async () => { const m = await import('/src/lib/account.ts'); await m.recordLabelExport(1, 'LBX'); }")
    browser.close()
    print('browser_export_usage: OK')
