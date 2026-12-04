// 승인 요청 · 승인 코드 · 학급 코드 메일 · 로그인 잠금 · 비공개 설정 점검 (테스트 서버를 새로 켠 뒤 실행)
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('/opt/node22/lib/node_modules/playwright')); }
const B = process.env.BASE || 'http://localhost:8080/';
const OUT = process.env.OUT || '.';
const log = (...a) => console.log('•', ...a);
const post = body => fetch(B + 'api', { method: 'POST', body: JSON.stringify(body) }).then(r => r.json());
const lastMail = () => fetch(B + '__mail').then(r => r.json());

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/opt/pw-browsers/chromium' });
  const errors = [];
  const page = async vp => {
    const p = await (await browser.newContext({ viewport: vp || { width: 1280, height: 900 } })).newPage();
    p.on('pageerror', e => errors.push(e.message)); p.on('dialog', d => d.accept());
    return p;
  };
  const admin = await post({ action: 'signup', email: 'boss@s.kr', password: 'pass1234', name: '황관리' });

  // 새 교사 가입 (학교·학급·남길 말)
  const t = await page({ width: 390, height: 844 });
  await t.goto(B); await t.click('#goTeacher'); await t.click('#toggle');
  await t.fill('[name=name]', '이교사'); await t.fill('[name=email]', 'lee@s.kr'); await t.fill('[name=password]', 'pass1234'); await t.fill('[name=password2]', 'pass1234');
  await t.fill('[name=school]', '사이다초'); await t.fill('[name=classInfo]', '5학년 2반'); await t.fill('[name=message]', '5-2 담임입니다');
  await t.screenshot({ path: `${OUT}/signup-form.png`, fullPage: true });
  await t.click('.primary'); await t.waitForSelector('#toLogin');
  const m1 = await lastMail();
  log('관리자 알림:', m1.to, '|', m1.subject, '|', m1.body.split('\n').slice(2, 5).join(' / '));

  // 승인 전 로그인 → 승인 요청 다시 보내기
  await t.click('#toLogin'); await t.fill('[name=email]', 'lee@s.kr'); await t.fill('[name=password]', 'pass1234'); await t.click('.primary');
  await t.waitForSelector('#pendingBox:not([hidden])');
  await t.fill('#reqMsg', '빨리 부탁드려요'); await t.click('#reqAgain'); await t.waitForTimeout(500);
  log('재요청(1시간 이내):', (await t.textContent('#toast')).trim());

  // 관리자 승인 → 코드 표시 + 메일
  const a = await page();
  await a.goto(B); await a.click('#goTeacher'); await a.fill('[name=email]', 'boss@s.kr'); await a.fill('[name=password]', 'pass1234'); await a.click('.primary');
  await a.waitForSelector('.welcome'); await a.goto(B + '#admin'); await a.waitForSelector('[data-atab=teachers]'); await a.click('[data-atab=teachers]');
  await a.waitForSelector('[data-ok]');
  log('대기 목록:', (await a.locator('.list li').first().textContent()).replace(/\s+/g, ' ').trim().slice(0, 80));
  await a.click('[data-ok="lee@s.kr"]'); await a.waitForSelector('dialog[open] .big-code');
  const codes = await a.locator('dialog .big-code').allTextContents();
  log('승인 결과 창:', codes.join(' / '));
  await a.screenshot({ path: `${OUT}/approve-result.png` });
  await a.click('#dlgClose');
  const m2 = await lastMail();
  log('승인 메일 제목:', m2.subject, '| 학급 코드 포함:', m2.body.includes(codes[1]));

  // 첫 로그인: 승인 코드 필요
  await t.goto(B); await t.click('#goTeacher'); await t.fill('[name=email]', 'lee@s.kr'); await t.fill('[name=password]', 'pass1234'); await t.click('.primary');
  await t.waitForSelector('#codeWrap:not([hidden])'); log('승인 코드 요청:', (await t.textContent('.form-error')).trim());
  await t.fill('[name=approvalCode]', '000000'); await t.click('.primary'); await t.waitForTimeout(500);
  log('틀린 코드:', (await t.textContent('.form-error')).trim());
  await t.fill('[name=approvalCode]', codes[0]); await t.click('.primary'); await t.waitForSelector('.welcome');
  log('미리 만든 학급:', (await t.textContent('.class-card h3')).trim(), (await t.textContent('.class-card .code-chip b')).trim(), '| 안내:', await t.locator('.class-card .notice').count());
  await t.screenshot({ path: `${OUT}/teacher-first.png`, fullPage: true });
  log('두 번째 로그인(코드 없이):', !!(await post({ action: 'login', email: 'lee@s.kr', password: 'pass1234' })).token);

  // 로그인 잠금 + 관리자 잠금 풀기
  for (let i = 0; i < 5; i++) await post({ action: 'login', email: 'lee@s.kr', password: 'wrong' });
  log('5번 틀린 뒤:', (await post({ action: 'login', email: 'lee@s.kr', password: 'pass1234' })).error.slice(0, 30));
  await a.click('[data-atab=teachers]'); await a.waitForSelector('[data-unlock]'); await a.click('[data-unlock]'); await a.waitForTimeout(600);
  log('잠금 풀기 후 로그인:', !!(await post({ action: 'login', email: 'lee@s.kr', password: 'pass1234' })).token);

  // 비공개 설정: 가입 코드
  await a.click('[data-atab=system]'); await a.waitForSelector('#setForm');
  log('설정 전:', (await a.textContent('#setForm + .hint')).trim().slice(0, 30));
  await a.fill('#setForm [name=signupCode]', 'saida26'); await a.click('#setForm .primary'); await a.waitForSelector('#setForm');
  await a.waitForTimeout(500);
  log('설정 후:', (await a.textContent('#setForm + .hint')).trim().slice(0, 30));
  log('가입 코드 없이:', (await post({ action: 'signup', email: 'x@s.kr', password: 'pass1234', name: 'x', school: 's', classInfo: 'c' })).error);
  log('가입 코드로:', (await post({ action: 'signup', email: 'x@s.kr', password: 'pass1234', name: 'x', school: 's', classInfo: 'c', signupCode: 'saida26' })).pending);
  log('본인 빠진 관리자 목록:', (await post({ action: 'adminSaveSettings', token: admin.token, adminEmails: ['other@s.kr'], signupCode: '' })).error);

  log('페이지 오류:', errors.length ? errors : '없음');
  await browser.close();
  if (errors.length) process.exit(1);
})().catch(e => { console.error('FAIL', e); process.exit(1); });
