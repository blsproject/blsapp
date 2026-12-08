"""Verification code entry and OTP API contracts; no real email or code is used."""
import os
import re

from browser_admin import FakeApi, plain_member
from playwright.sync_api import expect, sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(args=['--no-sandbox'])
    context = browser.new_context()
    member = {**plain_member(), 'emailVerified': False}
    api = FakeApi(member)
    api.install(context)
    calls = []

    def otp(route):
        body = route.request.post_data_json
        calls.append((route.request.url.split('/api/')[-1], body))
        if route.request.url.endswith('/verify-email') and body['otp'] == '000000':
            route.fulfill(status=400, json={'message': 'Invalid verification code'})
        else:
            route.fulfill(json={'status': True})

    context.route('**/api/neon-auth/email-otp/**', otp)
    page = context.new_page()
    page.goto('http://localhost:' + os.environ.get('APP_PORT', '3001'))
    page.get_by_role('button', name=re.compile(rf"^Account \S+: {re.escape(member['email'])}$")).click()
    dialog = page.get_by_role('dialog')
    dialog.get_by_role('button', name='Send Verification Email').click()
    expect(dialog.get_by_text('Verification code sent', exact=False)).to_be_visible()
    code = dialog.get_by_label('Verification code', exact=True)
    code.fill('000000')
    dialog.get_by_role('button', name='Verify Email', exact=True).click()
    expect(dialog.get_by_role('alert')).to_have_text('Invalid verification code')
    code.fill('123456')
    dialog.get_by_role('button', name='Verify Email', exact=True).click()
    expect(dialog.get_by_text('Email verified', exact=True)).to_be_visible()
    expect(code).to_have_count(0)
    assert calls[0] == ('neon-auth/email-otp/send-verification-otp', {'email': member['email'], 'type': 'email-verification'})
    assert calls[-1] == ('neon-auth/email-otp/verify-email', {'email': member['email'], 'otp': '123456'})
    browser.close()
    print('browser_verification: OK')
