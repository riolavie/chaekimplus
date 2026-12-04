/**
 * 책임플러스 - Google Apps Script 서버
 *
 * 문의: riolavie0516@naver.com
 *
 * 설치 방법은 README.md 를 참고하세요.
 * 1) 구글 스프레드시트 > 확장 프로그램 > Apps Script 에 이 코드를 붙여넣기
 * 2) 함수 목록에서 setup 을 선택해 한 번 실행 (권한 승인)
 * 3) 배포 > 새 배포 > 웹 앱 (실행: 나 / 액세스 권한: 모든 사용자)
 */

// 교사 회원가입 코드. 비워두면 URL을 아는 누구나 교사로 가입할 수 있습니다.
// 예: const SIGNUP_CODE = 'our-school-2026';
// ※ 관리자 콘솔 ⚙️ 시스템에서 정하면 코드 밖(스크립트 속성)에 비공개로 저장되고, 그 값이 우선합니다. (권장)
const SIGNUP_CODE = '';

// 최고 관리자 교사 아이디(이메일 형식). 새로 가입한 교사는 관리자가 승인해야 로그인할 수 있습니다.
// 여러 명이면 쉼표로: ['admin@school.kr', 'vice@school.kr']
// 비워두면 이 서버에 가장 먼저 가입한 교사가 관리자가 됩니다.
const ADMIN_EMAILS = [];

// 문의처 (비밀번호 찾기 메일 등에 표시)
const CONTACT_EMAIL = 'riolavie0516@naver.com';

// 교사 로그인 유지 기간(일)
const SESSION_DAYS = 30;

// 서버 코드 버전. 앱이 이 값으로 서버 코드 업데이트가 필요한지 판단합니다.
const SERVER_VERSION = 19;

const LOGIN_MAX_FAILS = 5;     // 교사 비밀번호를 연속으로 틀리면
const LOGIN_LOCK_MINUTES = 10; // 이 시간 동안 로그인 잠금
const REQUEST_GAP_MINUTES = 60; // 승인 요청 다시 보내기 간격

const SHEETS = {
  // status: '' 또는 approved = 승인됨, pending = 승인 대기, rejected = 거절됨
  // approvalHash: 승인 메일의 승인 코드(해시). 첫 로그인 때 입력하면 verified = 1
  Teachers: ['email', 'name', 'salt', 'hash', 'createdAt', 'status', 'decidedAt', 'decidedBy',
             'school', 'classInfo', 'message', 'lastRequestAt', 'approvalHash', 'verified', 'fails', 'lockedUntil'],
  Sessions: ['token', 'email', 'expiresAt'],
  Classes: ['classCode', 'className', 'teacherEmail', 'inspectors', 'tasksJson', 'updatedAt',
            'studentsJson', 'settingsJson', 'rolesChangedAt', 'roleMonthsJson'],
  // 학생 한 명에 대한 평가 한 건이 한 줄 (5단 척도)
  Records: ['recordId', 'classCode', 'className', 'date', 'taskId', 'taskName', 'studentNo', 'studentName',
            'score', 'scoreLabel', 'memo', 'inspectorClass', 'inspectorNo', 'inspectorName', 'inspectedAt', 'receivedAt'],
  // 역할이 바뀔 때마다 한 줄씩 기록
  RoleHistory: ['classCode', 'month', 'changedAt', 'teacherEmail', 'assignments'],
  // 비밀번호 찾기 인증 코드 (해시로만 저장)
  Resets: ['email', 'codeHash', 'expiresAt', 'attempts', 'sentAt'],
  // 학생 개인 비밀번호(숫자 4자리). 교사가 확인할 수 있도록 pin 열에 저장 (salt·hash 는 이전 버전 호환용)
  StudentPins: ['classCode', 'studentNo', 'salt', 'hash', 'fails', 'lockedUntil', 'updatedAt', 'pin', 'mustChange'],
  StudentSessions: ['token', 'classCode', 'studentNo', 'expiresAt'],
  // 선생님이 학생에게 남기는 날짜별 피드백 (학생 화면에 항상 표시)
  Feedback: ['classCode', 'date', 'studentNo', 'text', 'updatedAt', 'teacherEmail'],
  // 학급 코드를 바꾼 기록: 예전 코드로 전송을 기다리던 평가를 새 학급으로 연결
  ClassAliases: ['oldCode', 'newCode', 'changedAt', 'teacherEmail'],
  // 메일 발송 기록 (성공·실패 원인 확인용)
  MailLog: ['sentAt', 'to', 'subject', 'result'],
};

const STUDENT_SESSION_DAYS = 180;
const DEFAULT_PIN = '1234';  // 처음·초기화 후 비밀번호. 학생은 입장하자마자 자기 비밀번호로 바꿈
const PIN_MAX_FAILS = 5;     // 연속으로 틀리면
const PIN_LOCK_MINUTES = 5;  // 이 시간 동안 잠금

const RESET_MINUTES = 15;   // 인증 코드 유효 시간
const RESET_MAX_TRIES = 5;  // 코드 입력 허용 횟수

const SCALE_LABELS = { 5: '매우 잘함', 4: '잘함', 3: '보통', 2: '아쉬움', 1: '노력 필요' };

function setup() {
  // 스프레드시트에서 연 Apps Script가 아니라 따로 만든 프로젝트라면, 저장용 스프레드시트를 새로 만듭니다.
  if (!SpreadsheetApp.getActiveSpreadsheet() && !PropertiesService.getScriptProperties().getProperty('SHEET_ID')) {
    const ss = SpreadsheetApp.create('책임플러스 DB');
    PropertiesService.getScriptProperties().setProperty('SHEET_ID', ss.getId());
  }
  Object.keys(SHEETS).forEach(sheet_);
  Logger.log('데이터 저장 위치: ' + ss_().getUrl());
  Logger.log('메일 발송 가능 수(오늘 남은 양): ' + MailApp.getRemainingDailyQuota());
}

/**
 * 관리자용: 메일을 받을 수 없는 선생님의 비밀번호를 직접 초기화합니다.
 * Apps Script 편집기에서 아래 함수의 이메일·새 비밀번호를 바꾼 뒤 resetPasswordByAdmin 을 실행하세요.
 */
function resetPasswordByAdmin() {
  const email = 'teacher@school.kr';   // ← 선생님 아이디
  const newPassword = 'change-me-123'; // ← 새 비밀번호 (6자 이상)
  setPassword_(normEmail_(email), newPassword);
  Logger.log(email + ' 의 비밀번호를 초기화했습니다. 선생님께 새 비밀번호를 알려주고, 로그인 후 바꾸도록 안내하세요.');
}

function ss_() {
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) return active;
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) fail_('저장할 스프레드시트가 없습니다. Apps Script에서 setup 함수를 한 번 실행해 주세요.', 'SERVER');
  return SpreadsheetApp.openById(id);
}

function doGet() {
  return out_({ ok: true, app: 'chaekim-plus', version: SERVER_VERSION, time: new Date().toISOString() });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return out_({ ok: false, error: '잘못된 요청입니다.', code: 'BAD' });
  }
  const fn = ACTIONS[req.action];
  if (!fn) return out_({ ok: false, error: '알 수 없는 요청: ' + req.action, code: 'BAD' });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    return out_({ ok: false, error: '서버가 바쁩니다. 잠시 후 다시 시도합니다.', code: 'BUSY' });
  }
  try {
    return out_(Object.assign({ ok: true }, fn(req)));
  } catch (err) {
    return out_({ ok: false, error: err.message, code: err.code || 'SERVER' });
  } finally {
    lock.releaseLock();
  }
}

const ACTIONS = {
  ping: () => ({ time: new Date().toISOString(), version: SERVER_VERSION }),

  signup(req) {
    const signupCode = settings_().signupCode;
    if (signupCode && req.signupCode !== signupCode) fail_('가입 코드가 올바르지 않습니다.', 'BAD');
    const email = normEmail_(req.email);
    const name = String(req.name || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail_('아이디는 이메일 형식이어야 합니다.', 'BAD');
    if (!name) fail_('이름을 입력해 주세요.', 'BAD');
    if (String(req.password || '').length < 6) fail_('비밀번호는 6자 이상이어야 합니다.', 'BAD');
    if (findTeacher_(email)) fail_('이미 가입된 아이디입니다.', 'BAD');
    const salt = Utilities.getUuid();
    const now = new Date().toISOString();
    // 관리자 본인(또는 서버의 첫 교사)은 바로 승인, 그 밖에는 승인 대기
    const first = rows_('Teachers').length === 0;
    const auto = first || settings_().adminEmails.indexOf(email) >= 0;
    const t = { email, name, salt, hash: hash_(req.password, salt), createdAt: now,
      status: auto ? 'approved' : 'pending', decidedAt: auto ? now : '', decidedBy: auto ? 'auto' : '',
      school: clip_(req.school, 60), classInfo: clip_(req.classInfo, 40), message: clip_(req.message, 300),
      lastRequestAt: auto ? '' : now, verified: auto ? '1' : '' };
    saveTeacher_(t, {});
    if (!auto) {
      notifyApprovalRequest_(t, req.appUrl, false);
      return { pending: true, email, name };
    }
    return { email, name, token: newSession_(email), classes: [], isAdmin: isAdmin_(email) };
  },

  login(req) {
    const email = normEmail_(req.email);
    const t = checkTeacherPassword_(email, req.password);
    checkApproved_(t);
    // 승인 후 첫 로그인: 승인 메일의 승인 코드로 본인 확인
    if (t.approvalHash && t.verified !== '1') {
      const code = String(req.approvalCode || '').trim();
      if (!code) fail_('승인 메일로 받은 승인 코드 6자리를 입력해 주세요.', 'NEED_CODE');
      if (hash_(code, email) !== t.approvalHash) fail_('승인 코드가 맞지 않습니다. 승인 메일을 다시 확인해 주세요.', 'NEED_CODE');
      saveTeacher_(t, { verified: '1', approvalHash: '' });
    }
    return { email, name: t.name, token: newSession_(email), classes: classesOf_(email), isAdmin: isAdmin_(email) };
  },

  // 승인을 기다리는 교사: 관리자에게 승인 요청 다시 보내기
  requestApproval(req) {
    const email = normEmail_(req.email);
    const t = checkTeacherPassword_(email, req.password);
    if (t.status !== 'pending') fail_('승인을 기다리는 계정이 아닙니다.', 'BAD');
    const gap = REQUEST_GAP_MINUTES * 60000;
    if (t.lastRequestAt && Date.now() - new Date(t.lastRequestAt).getTime() < gap) {
      const left = Math.ceil((gap - (Date.now() - new Date(t.lastRequestAt).getTime())) / 60000);
      fail_('승인 요청을 이미 보냈어요. ' + left + '분 뒤에 다시 보낼 수 있습니다.', 'BAD');
    }
    saveTeacher_(t, { lastRequestAt: new Date().toISOString(), message: req.message ? clip_(req.message, 300) : t.message });
    notifyApprovalRequest_(t, req.appUrl, true);
    return { sent: true };
  },

  // 비밀번호 찾기 1단계: 가입된 이메일이면 6자리 인증 코드를 메일로 보냄
  requestReset(req) {
    const email = normEmail_(req.email);
    const done = { message: '가입된 아이디라면 인증 코드를 메일로 보냈습니다. 메일함(스팸함 포함)을 확인해 주세요.' };
    const t = findTeacher_(email);
    if (!t) return done; // 가입 여부를 드러내지 않음
    const prev = rows_('Resets').find(r => r.email === email);
    if (prev && Date.now() - new Date(prev.sentAt).getTime() < 60 * 1000) {
      fail_('인증 코드를 방금 보냈습니다. 1분 뒤에 다시 요청해 주세요.', 'BAD');
    }
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const now = new Date();
    const row = [email, hash_(code, email), new Date(now.getTime() + RESET_MINUTES * 60000).toISOString(), '0', now.toISOString()];
    const sh = sheet_('Resets');
    if (prev) sh.getRange(prev._row, 1, 1, row.length).setValues([row]);
    else sh.appendRow(row);
    const sent = sendMail_(email, '[책임플러스] 비밀번호 재설정 인증 코드',
      t.name + ' 선생님, 안녕하세요.\n\n비밀번호 재설정 인증 코드: ' + code +
      '\n\n이 코드는 ' + RESET_MINUTES + '분 동안 유효합니다.\n직접 요청하지 않으셨다면 이 메일을 무시하세요.' +
      '\n\n문의: ' + CONTACT_EMAIL);
    if (!sent.ok) fail_('인증 코드 메일을 보내지 못했습니다. 관리자에게 비밀번호 초기화를 요청해 주세요. (' + CONTACT_EMAIL + ')', 'SERVER');
    return done;
  },

  // 비밀번호 찾기 2단계: 코드 확인 후 새 비밀번호 저장, 바로 로그인
  resetPassword(req) {
    const email = normEmail_(req.email);
    const invalid = '인증 코드가 올바르지 않거나 만료되었습니다. 코드를 다시 요청해 주세요.';
    const r = rows_('Resets').find(x => x.email === email);
    if (!r || !r.codeHash || r.expiresAt < new Date().toISOString()) fail_(invalid, 'BAD');
    const tries = Number(r.attempts || 0) + 1;
    const sh = sheet_('Resets');
    if (tries > RESET_MAX_TRIES) {
      sh.getRange(r._row, 2).setValue('');
      fail_('입력 횟수를 넘었습니다. 인증 코드를 다시 요청해 주세요.', 'BAD');
    }
    if (hash_(String(req.code || '').trim(), email) !== r.codeHash) {
      sh.getRange(r._row, 4).setValue(String(tries));
      fail_('인증 코드가 올바르지 않습니다. (남은 시도 ' + (RESET_MAX_TRIES - tries) + '회)', 'BAD');
    }
    if (String(req.password || '').length < 6) fail_('비밀번호는 6자 이상이어야 합니다.', 'BAD');
    sh.getRange(r._row, 2).setValue(''); // 코드는 한 번만 사용
    setPassword_(email, req.password);
    const t = findTeacher_(email);
    checkApproved_(t);
    // 메일 인증 코드로 메일함 주인임이 확인되었으므로 승인 코드 확인도 완료
    if (t.approvalHash && t.verified !== '1') saveTeacher_(t, { verified: '1', approvalHash: '' });
    return { email, name: t.name, token: newSession_(email), classes: classesOf_(email), isAdmin: isAdmin_(email) };
  },

  listClasses(req) {
    const email = auth_(req);
    return { classes: classesOf_(email), isAdmin: isAdmin_(email) };
  },

  // 교사: 학급 코드 바꾸기 (모든 시트의 코드를 함께 바꿈)
  changeClassCode(req) {
    const c = teacherClass_(req);
    const oldCode = c.classCode;
    const newCode = String(req.newCode || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,10}$/.test(newCode)) fail_('학급 코드는 영문 대문자·숫자 4~10자로 정해 주세요.', 'BAD');
    if (newCode === oldCode) fail_('지금과 같은 코드입니다.', 'BAD');
    if (findClass_(newCode)) fail_('이미 다른 학급이 쓰고 있는 코드입니다.', 'BAD');
    const taken = aliasOf_(newCode);
    if (taken && taken.newCode !== oldCode) fail_('예전에 다른 학급이 쓰던 코드라서 쓸 수 없습니다.', 'BAD');
    const moved = {
      Records: replaceCode_('Records', 'classCode', oldCode, newCode),
      Feedback: replaceCode_('Feedback', 'classCode', oldCode, newCode),
      StudentPins: replaceCode_('StudentPins', 'classCode', oldCode, newCode),
      StudentSessions: replaceCode_('StudentSessions', 'classCode', oldCode, newCode),
      RoleHistory: replaceCode_('RoleHistory', 'classCode', oldCode, newCode),
    };
    replaceCode_('Classes', 'classCode', oldCode, newCode);
    // 별칭: 이 학급의 예전 코드들이 모두 새 코드를 가리키게, 되돌린 코드는 별칭에서 제외
    replaceCode_('ClassAliases', 'newCode', oldCode, newCode);
    if (taken) sheet_('ClassAliases').getRange(taken._row, 1, 1, 2).setValues([['', '']]);
    sheet_('ClassAliases').appendRow([oldCode, newCode, new Date().toISOString(), c.teacherEmail]);
    return { oldCode, newCode, moved, cls: toClass_(findClass_(newCode)) };
  },

  // 관리자: 테스트 메일 보내기 (관리자 알림 주소로)
  adminTestMail(req) {
    const me = adminAuth_(req);
    const list = notifyEmails_().slice();
    if (list.indexOf(me) < 0) list.push(me);
    return {
      results: list.map(to => Object.assign({ to }, sendMail_(to, '[책임플러스] 테스트 메일',
        '책임플러스 서버에서 보낸 테스트 메일입니다.\n이 메일이 보이면 교사 가입 알림과 비밀번호 찾기 메일도 이 주소로 받을 수 있습니다.' +
        '\n\n보낸 계정: Apps Script를 배포한 Google 계정'))),
    };
  },

  // 관리자: 전체 현황
  adminOverview(req) {
    adminAuth_(req);
    const now = new Date();
    const tz = Session.getScriptTimeZone();
    const day = d => Utilities.formatDate(d, tz, 'yyyy-MM-dd');
    const today = day(now);
    const weekAgo = day(new Date(now.getTime() - 6 * 86400000));
    const month = today.slice(0, 7);
    const teachers = rows_('Teachers');
    const classes = rows_('Classes');
    const records = rows_('Records');
    const feedback = rows_('Feedback').filter(f => f.text);
    const sessions = rows_('Sessions');
    const lastLogin = {};
    sessions.forEach(x => {
      // 세션 만료일 - 유지 기간 = 로그인 시각
      const t = new Date(new Date(x.expiresAt).getTime() - SESSION_DAYS * 86400000).toISOString();
      if (x.expiresAt > '1970-01-02' && (!lastLogin[x.email] || t > lastLogin[x.email])) lastLogin[x.email] = t;
    });
    const tName = {};
    teachers.forEach(t => { tName[t.email] = t.name; });
    let quota = null;
    try { quota = MailApp.getRemainingDailyQuota(); } catch (e) { /* 권한 없음 */ }
    let sheetUrl = '';
    try { sheetUrl = ss_().getUrl(); } catch (e) { /* 없음 */ }
    return {
      serverVersion: SERVER_VERSION,
      sheetUrl,
      mailQuota: quota,
      admins: adminEmails_(),
      signupCode: !!settings_().signupCode,
      settings: { adminEmails: settings_().adminEmails, signupCode: settings_().signupCode,
        notifyEmails: settings_().notifyEmails, stored: settings_().stored },
      counts: {
        teachers: teachers.filter(t => !t.status || t.status === 'approved').length,
        pending: teachers.filter(t => t.status === 'pending').length,
        classes: classes.length,
        students: classes.reduce((a, c) => a + parseJson_(c.studentsJson, []).length, 0),
        records: records.length,
        recordsToday: records.filter(r => r.date === today).length,
        recordsWeek: records.filter(r => r.date >= weekAgo).length,
        recordsMonth: records.filter(r => r.date.indexOf(month) === 0).length,
        feedback: feedback.length,
        activeClassesWeek: new Set(records.filter(r => r.date >= weekAgo).map(r => r.classCode)).size,
      },
      daily: Array.from({ length: 14 }, (_, i) => {
        const d = day(new Date(now.getTime() - (13 - i) * 86400000));
        return { date: d, records: records.filter(r => r.date === d).length };
      }),
      classes: classes.map(c => {
        const rs = records.filter(r => r.classCode === c.classCode);
        const last = rs.reduce((m, r) => (r.date > m ? r.date : m), '');
        return {
          classCode: c.classCode, className: c.className, teacher: tName[c.teacherEmail] || c.teacherEmail,
          teacherEmail: c.teacherEmail, students: parseJson_(c.studentsJson, []).length,
          recordsWeek: rs.filter(r => r.date >= weekAgo).length, recordsTotal: rs.length, lastDate: last,
          avg: rs.length ? rs.reduce((a, r) => a + Number(r.score), 0) / rs.length : null,
        };
      }),
      teachers: teachers.map(t => ({
        email: t.email, name: t.name, status: t.status || 'approved', createdAt: t.createdAt,
        lastLogin: lastLogin[t.email] || '', isAdmin: isAdmin_(t.email),
        classes: classes.filter(c => c.teacherEmail === t.email).length,
        school: t.school || '', classInfo: t.classInfo || '', message: t.message || '', lastRequestAt: t.lastRequestAt || '',
        needsCode: !!t.approvalHash && t.verified !== '1',
        locked: !!(t.lockedUntil && t.lockedUntil > now.toISOString()),
      })),
      sheets: Object.keys(SHEETS).map(n => ({ name: n, rows: Math.max(0, sheet_(n).getLastRow() - 1) })),
      adminEmails: adminEmails_(),
      notifyEmails: notifyEmails_(),
      mailLog: rows_('MailLog').slice(-15).reverse().map(m => ({ sentAt: m.sentAt, to: m.to, subject: m.subject, result: m.result })),
    };
  },

  // 관리자: 교사 목록과 가입 신청
  adminListTeachers(req) {
    adminAuth_(req);
    const classes = rows_('Classes');
    return {
      teachers: rows_('Teachers').map(t => {
        const mine = classes.filter(c => c.teacherEmail === t.email);
        return {
          email: t.email, name: t.name, createdAt: t.createdAt, status: t.status || 'approved',
          decidedAt: t.decidedAt || '', isAdmin: isAdmin_(t.email), classes: mine.length,
          students: mine.reduce((a, c) => a + parseJson_(c.studentsJson, []).length, 0),
        };
      }),
    };
  },

  // 관리자: 가입 승인 / 거절
  // 승인하면 학급을 미리 만들고, 학급 코드와 승인 코드(첫 로그인 본인 확인용)를 메일로 보냄
  adminSetTeacherStatus(req) {
    const admin = adminAuth_(req);
    const status = req.status === 'approved' ? 'approved' : req.status === 'rejected' ? 'rejected' : '';
    if (!status) fail_('잘못된 요청입니다.', 'BAD');
    const t = findTeacher_(normEmail_(req.email));
    if (!t) fail_('교사를 찾을 수 없습니다.', 'NOT_FOUND');
    if (isAdmin_(t.email)) fail_('관리자 계정의 상태는 바꿀 수 없습니다.', 'BAD');
    const now = new Date().toISOString();
    if (status === 'rejected') {
      saveTeacher_(t, { status, decidedAt: now, decidedBy: admin });
      const sessions = sheet_('Sessions');
      rows_('Sessions').filter(x => x.email === t.email)
        .forEach(x => sessions.getRange(x._row, 3).setValue('1970-01-01T00:00:00.000Z'));
      const sent = sendMail_(t.email, '[책임플러스] 교사 가입 결과 안내',
        t.name + ' 선생님, 안녕하세요.\n\n책임플러스 교사 가입 신청이 승인되지 않았습니다.\n\n문의: ' + CONTACT_EMAIL);
      return { email: t.email, status, mailed: sent.ok };
    }
    const code = newApprovalCode_();
    saveTeacher_(t, { status, decidedAt: now, decidedBy: admin, approvalHash: hash_(code, t.email), verified: '' });
    let cls = rows_('Classes').find(c => c.teacherEmail === t.email);
    if (!cls) {
      const classCode = uniqueClassCode_();
      sheet_('Classes').appendRow([classCode, t.classInfo || t.name + ' 선생님 학급', t.email, '', '[]', now,
        '[]', JSON.stringify({ evalTopN: 3, evalMinChecks: 3, showMemos: false }), '', '{}']);
      cls = findClass_(classCode);
    }
    const sent = sendApprovalMail_(t, code, cls, req.appUrl);
    return { email: t.email, status, mailed: sent.ok, approvalCode: code, classCode: cls.classCode, className: cls.className };
  },

  // 관리자: 승인 코드 다시 발급 (메일을 못 받았을 때. 화면에 보이는 코드를 직접 알려줘도 됨)
  adminReissueCode(req) {
    adminAuth_(req);
    const t = findTeacher_(normEmail_(req.email));
    if (!t || t.status !== 'approved') fail_('승인된 교사가 아닙니다.', 'BAD');
    const code = newApprovalCode_();
    saveTeacher_(t, { approvalHash: hash_(code, t.email), verified: '' });
    const cls = rows_('Classes').find(c => c.teacherEmail === t.email);
    const sent = sendApprovalMail_(t, code, cls, req.appUrl);
    return { email: t.email, mailed: sent.ok, approvalCode: code, classCode: cls ? cls.classCode : '' };
  },

  // 관리자: 서버 설정(관리자 아이디·가입 코드)을 코드 밖 스크립트 속성에 비공개 저장
  adminSaveSettings(req) {
    const me = adminAuth_(req);
    const list = (req.adminEmails || []).map(normEmail_).filter(Boolean);
    if (list.some(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) fail_('관리자 아이디는 이메일 형식이어야 합니다.', 'BAD');
    if (list.indexOf(me) < 0) fail_('관리자 목록에 지금 로그인한 본인 아이디(' + me + ')가 있어야 합니다.', 'BAD');
    const signupCode = String(req.signupCode || '').trim().slice(0, 40);
    const notify = (req.notifyEmails || []).map(normEmail_).filter(Boolean);
    if (notify.some(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) fail_('알림 받을 메일 주소 형식이 올바르지 않습니다.', 'BAD');
    const props = PropertiesService.getScriptProperties();
    props.setProperty('NOTIFY_EMAILS', JSON.stringify(notify));
    props.setProperty('ADMIN_EMAILS', JSON.stringify(list));
    props.setProperty('SIGNUP_CODE', signupCode);
    return { settings: settings_() };
  },

  // 관리자: 로그인 잠금 풀기
  adminUnlockTeacher(req) {
    adminAuth_(req);
    const t = findTeacher_(normEmail_(req.email));
    if (!t) fail_('교사를 찾을 수 없습니다.', 'NOT_FOUND');
    saveTeacher_(t, { fails: '0', lockedUntil: '' });
    return { unlocked: true };
  },

  saveClass(req) {
    const email = auth_(req);
    const c = req.cls || {};
    const code = String(c.classCode || '').toUpperCase();
    if (!/^[A-Z0-9]{4,10}$/.test(code)) fail_('학급 코드 형식이 올바르지 않습니다.', 'BAD');
    if (!findClass_(code) && aliasOf_(code)) fail_('이 학급의 코드가 바뀌었습니다. 화면을 새로고침한 뒤 다시 저장해 주세요.', 'BAD');
    const className = String(c.className || '').trim();
    if (!className) fail_('학급 이름을 입력해 주세요.', 'BAD');
    const students = (c.students || [])
      .map(s => ({ no: String(parseInt(s.no, 10)), name: String(s.name || '').trim() }))
      .filter(s => s.no !== 'NaN');
    const tasks = (c.tasks || [])
      .filter(t => t && String(t.name || '').trim())
      .map(t => ({
        id: String(t.id),
        name: String(t.name).trim(),
        count: clampInt_(t.count, 0, 100, 1),
        inspector: !!t.inspector,
        assigneeNos: (t.assigneeNos || []).map(String),
      }));
    // 검사 담당 = '검사 역할'로 표시된 역할에 배정된 학생
    const inspectors = [];
    tasks.filter(t => t.inspector).forEach(t => t.assigneeNos.forEach(no => {
      if (inspectors.indexOf(no) < 0) inspectors.push(no);
    }));
    const settings = {
      evalTopN: clampInt_(c.evalTopN, 1, 30, 3),
      evalMinChecks: clampInt_(c.evalMinChecks, 0, 100, 3),
      showMemos: !!c.showMemos,
    };
    const roleMonths = {};
    Object.keys(c.roleMonths || {}).forEach(m => {
      if (/^\d{4}-\d{2}$/.test(m)) roleMonths[m] = c.roleMonths[m];
    });
    const now = new Date().toISOString();
    const row = [code, className, email, inspectors.join(','), JSON.stringify(tasks), now,
                 JSON.stringify(students), JSON.stringify(settings), String(c.rolesChangedAt || ''),
                 JSON.stringify(roleMonths)];

    const sh = sheet_('Classes');
    const existing = rows_('Classes').find(r => r.classCode === code);
    const prev = existing ? toClass_(existing) : { tasks: [] };
    if (existing) {
      if (existing.teacherEmail !== email) fail_('이미 다른 선생님이 사용 중인 학급 코드입니다.', 'FORBIDDEN');
      sh.getRange(existing._row, 1, 1, row.length).setValues([row]);
    } else {
      sh.appendRow(row);
    }
    const after = rolesText_(tasks, students);
    if (after && after !== rolesText_(prev.tasks, students)) {
      const month = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM');
      sheet_('RoleHistory').appendRow([code, String(c.rolesMonth || month), now, email, after]);
    }
    return { cls: toClass_(rows_('Classes').find(r => r.classCode === code)) };
  },

  getClassConfig(req) {
    const c = findClass_(req.classCode);
    if (!c) failNotFound_(req.classCode);
    const cls = toClass_(c);
    delete cls.teacherEmail;
    delete cls.roleMonths;
    return { config: cls };
  },

  submitRecords(req) {
    const c = findClass_(req.classCode, true); // 코드가 바뀌기 전에 저장된 평가도 받음
    if (!c) fail_('학급 코드를 찾을 수 없습니다.', 'NOT_FOUND');
    const cls = toClass_(c);
    const st = req.student || {};
    if (cls.inspectors.indexOf(String(st.number)) < 0) {
      fail_(st.number + '번 학생은 검사 담당 학생이 아닙니다. 선생님께 확인해 주세요.', 'FORBIDDEN');
    }
    const sh = sheet_('Records');
    const seen = {};
    if (sh.getLastRow() > 1) {
      sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(r => { seen[r[0]] = true; });
    }
    const now = new Date().toISOString();
    const rows = [];
    (req.records || []).forEach(r => {
      const score = parseInt(r.score, 10);
      if (!r.recordId || seen[r.recordId] || !SCALE_LABELS[score]) return;
      seen[r.recordId] = true;
      rows.push([r.recordId, cls.classCode, cls.className, r.date, r.taskId, r.taskName,
                 String(r.studentNo), r.studentName || '', String(score), SCALE_LABELS[score], r.memo || '',
                 st.classNo || '', String(st.number), st.name || '', r.inspectedAt || '', now]);
    });
    if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    return { accepted: rows.length, duplicates: (req.records || []).length - rows.length };
  },

  getRecords(req) {
    const email = auth_(req);
    const c = findClass_(req.classCode);
    if (!c || c.teacherEmail !== email) fail_('학급을 찾을 수 없습니다.', 'NOT_FOUND');
    const records = rows_('Records')
      .filter(r => r.classCode === c.classCode)
      .map(r => { delete r._row; return r; });
    const feedback = rows_('Feedback').filter(f => f.classCode === c.classCode && f.text)
      .map(f => ({ date: f.date, studentNo: f.studentNo, text: f.text, updatedAt: f.updatedAt }));
    return { records, feedback };
  },

  // 교사: 학생에게 날짜별 피드백 남기기 (빈 글이면 삭제)
  saveFeedback(req) {
    const c = teacherClass_(req);
    const date = String(req.date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail_('날짜가 올바르지 않습니다.', 'BAD');
    const no = String(parseInt(req.studentNo, 10));
    const text = String(req.text || '').trim().slice(0, 300);
    const sh = sheet_('Feedback');
    const row = rows_('Feedback').find(f => f.classCode === c.classCode && f.date === date && f.studentNo === no);
    const data = [c.classCode, date, no, text, new Date().toISOString(), c.teacherEmail];
    if (row) sh.getRange(row._row, 1, 1, data.length).setValues([data]);
    else if (text) sh.appendRow(data);
    return { date, studentNo: no, text };
  },

  // 학생 입장: 반·번호·이름·학급 코드 + 개인 비밀번호(숫자 4자리)
  // 처음이거나 교사가 초기화했다면 비밀번호는 1234 이고, 맞게 입력하면 mustChange 를 돌려줌
  // → newPin·newPin2 와 함께 다시 오면 새 비밀번호로 바꾸고 입장
  studentLogin(req) {
    const c = findClass_(req.classCode);
    if (!c) failNotFound_(req.classCode);
    const cls = toClass_(c);
    const no = String(parseInt(req.number, 10));
    const strip = v => String(v || '').replace(/\s/g, '');
    if (cls.students.length) {
      const st = cls.students.find(x => x.no === no);
      if (!st) fail_('학급 명단에 ' + no + '번 학생이 없습니다. 번호를 확인해 주세요.', 'BAD');
      if (st.name && strip(st.name) !== strip(req.name)) fail_(no + '번의 이름이 명단과 다릅니다. 번호와 이름을 확인해 주세요.', 'BAD');
    }
    const now = new Date();
    const pin = String(req.pin || '');
    const row = pinRow_(cls.classCode, no);
    if (row.lockedUntil && row.lockedUntil > now.toISOString()) {
      fail_('비밀번호를 여러 번 틀려 잠시 잠겼습니다. ' + PIN_LOCK_MINUTES + '분 뒤에 다시 해 보세요.', 'BAD');
    }
    if (!checkPin_(row, pin)) {
      const fails = Number(row.fails || 0) + 1;
      const lock = fails >= PIN_MAX_FAILS ? new Date(now.getTime() + PIN_LOCK_MINUTES * 60000).toISOString() : '';
      savePinRow_(row, { fails: String(fails >= PIN_MAX_FAILS ? 0 : fails), lockedUntil: lock });
      fail_('비밀번호가 맞지 않습니다.' + (lock ? ' 잠시 잠겼습니다. ' + PIN_LOCK_MINUTES + '분 뒤에 다시 해 보세요.'
        : ' (남은 기회 ' + (PIN_MAX_FAILS - fails) + '번) 처음이라면 ' + DEFAULT_PIN + '를 입력하고, 잊었다면 선생님께 초기화를 부탁하세요.'), 'BAD');
    }
    const mustChange = !row.pin && !row.hash ? true : row.mustChange === '1';
    let changed = false;
    if (mustChange) {
      if (!req.newPin) {
        savePinRow_(row, { fails: '0', lockedUntil: '' });
        return { mustChange: true };
      }
      validateNewPin_(req.newPin, req.newPin2);
      savePinRow_(row, { pin: String(req.newPin), mustChange: '', salt: '', hash: '', fails: '0', lockedUntil: '' });
      changed = true;
    } else if (!row.pin || row.fails !== '0' || row.lockedUntil) {
      // 이전 버전(해시만 있음)이면 교사가 볼 수 있도록 비밀번호 열로 옮겨 저장
      savePinRow_(row, { pin: pin, salt: '', hash: '', fails: '0', lockedUntil: '' });
    }
    const token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
    const expires = new Date(now.getTime() + STUDENT_SESSION_DAYS * 86400000).toISOString();
    sheet_('StudentSessions').appendRow([token, cls.classCode, no, expires]);
    delete cls.teacherEmail;
    delete cls.roleMonths;
    return { token, config: cls, changed };
  },

  // 학생: 내 비밀번호 바꾸기 (현재 비밀번호 확인)
  changeMyPin(req) {
    const s = studentAuth_(req);
    const row = pinRow_(s.classCode, s.studentNo);
    if (!checkPin_(row, String(req.pin || ''))) fail_('현재 비밀번호가 맞지 않습니다.', 'BAD');
    validateNewPin_(req.newPin, req.newPin2);
    savePinRow_(row, { pin: String(req.newPin), mustChange: '', salt: '', hash: '', fails: '0', lockedUntil: '' });
    return { changed: true };
  },

  // 교사: 학급 학생들의 비밀번호와 상태 보기
  listStudentPins(req) {
    const c = teacherClass_(req);
    const cls = toClass_(c);
    const now = new Date().toISOString();
    const rows = rows_('StudentPins').filter(r => r.classCode === c.classCode);
    return {
      pins: cls.students.map(st => {
        const r = rows.find(x => x.studentNo === st.no) || {};
        const isDefault = (!r.pin && !r.hash) || r.mustChange === '1';
        return {
          no: st.no, name: st.name,
          pin: isDefault ? DEFAULT_PIN : (r.pin || ''),
          status: isDefault ? 'default' : r.pin ? 'set' : 'hidden',
          locked: !!(r.lockedUntil && r.lockedUntil > now),
          updatedAt: r.updatedAt || '',
        };
      }),
    };
  },

  // 학생: 내가 받은 평가 (평가자는 숨기고, 메모는 선생님이 허용한 경우에만)
  myRecords(req) {
    const s = studentAuth_(req);
    const c = findClass_(s.classCode);
    if (!c) fail_('학급을 찾을 수 없습니다.', 'NOT_FOUND');
    const cls = toClass_(c);
    const all = rows_('Records').filter(r => r.classCode === cls.classCode);
    const mine = all.filter(r => r.studentNo === s.studentNo);
    const months = [];
    mine.forEach(r => { const m = r.date.slice(0, 7); if (months.indexOf(m) < 0) months.push(m); });
    return {
      showMemos: cls.showMemos,
      records: mine.map(r => ({
        date: r.date, taskName: r.taskName, score: Number(r.score),
        memo: cls.showMemos ? r.memo : '', inspectedAt: r.inspectedAt,
      })),
      feedback: rows_('Feedback').filter(f => f.classCode === cls.classCode && f.studentNo === s.studentNo && f.text)
        .map(f => ({ date: f.date, text: f.text })),
      months: months.sort().map(m => {
        const st = monthStats_(all, cls, m).find(x => x.no === s.studentNo) || {};
        return { month: m, excellent: !!st.excellent };
      }),
    };
  },

  // 교사: 학생 비밀번호를 1234 로 초기화 (studentNo 하나 또는 all: true 로 전체)
  // 학생은 다음 입장 때 1234 로 들어와 새 비밀번호를 정함
  resetStudentPin(req) {
    const c = teacherClass_(req);
    const cls = toClass_(c);
    const targets = req.all ? cls.students.map(st => st.no) : [String(parseInt(req.studentNo, 10))];
    targets.forEach(no => savePinRow_(pinRow_(c.classCode, no),
      { pin: '', mustChange: '1', salt: '', hash: '', fails: '0', lockedUntil: '' }));
    const sessions = sheet_('StudentSessions');
    rows_('StudentSessions').filter(x => x.classCode === c.classCode && targets.indexOf(x.studentNo) >= 0)
      .forEach(x => sessions.getRange(x._row, 4).setValue('1970-01-01T00:00:00.000Z'));
    return { reset: targets.length, defaultPin: DEFAULT_PIN };
  },
};

// ---------- 학생 비밀번호 헬퍼 ----------

// 학생의 비밀번호 행 (없으면 아직 저장되지 않은 빈 행)
function pinRow_(classCode, no) {
  return rows_('StudentPins').find(r => r.classCode === classCode && r.studentNo === no) ||
    { classCode, studentNo: no, salt: '', hash: '', fails: '0', lockedUntil: '', pin: '', mustChange: '' };
}

function checkPin_(row, pin) {
  if ((!row.pin && !row.hash) || row.mustChange === '1') return pin === DEFAULT_PIN;
  if (row.pin) return row.pin === pin;
  return hash_(pin, row.salt) === row.hash; // 이전 버전
}

function savePinRow_(row, changes) {
  Object.keys(changes).forEach(k => { row[k] = changes[k]; });
  row.updatedAt = new Date().toISOString();
  const data = SHEETS.StudentPins.map(k => String(row[k] == null ? '' : row[k]));
  const sh = sheet_('StudentPins');
  if (row._row) sh.getRange(row._row, 1, 1, data.length).setValues([data]);
  else { sh.appendRow(data); row._row = sh.getLastRow(); }
}

function validateNewPin_(pin, pin2) {
  pin = String(pin || '');
  if (!/^\d{4}$/.test(pin)) fail_('새 비밀번호는 숫자 4자리로 정해 주세요.', 'BAD');
  if (pin === DEFAULT_PIN) fail_(DEFAULT_PIN + '는 처음 비밀번호라서 쓸 수 없어요. 다른 숫자 4자리로 정해 주세요.', 'BAD');
  if (pin !== String(pin2 || '')) fail_('새 비밀번호 두 개가 서로 다릅니다. 다시 입력해 주세요.', 'BAD');
}

function studentAuth_(req) {
  const s = req.token && rows_('StudentSessions').find(r => r.token === req.token);
  if (!s || s.expiresAt < new Date().toISOString()) fail_('다시 입장해 주세요.', 'AUTH');
  return s;
}

function teacherClass_(req) {
  const email = auth_(req);
  const c = findClass_(req.classCode);
  if (!c || c.teacherEmail !== email) fail_('학급을 찾을 수 없습니다.', 'NOT_FOUND');
  return c;
}

// 한 달 동안 학생별 평균과 우수 학생 여부 (앱의 월별 우수 학생 계산과 같은 규칙)
function monthStats_(records, cls, month) {
  const map = {};
  records.filter(r => r.date.indexOf(month) === 0).forEach(r => {
    const v = Number(r.score);
    if (!v) return;
    const m = map[r.studentNo] || (map[r.studentNo] = { no: r.studentNo, total: 0, sum: 0, top: 0 });
    m.total++;
    m.sum += v;
    if (v === 5) m.top++;
  });
  const rows = Object.keys(map).map(k => {
    const m = map[k];
    m.avg = m.sum / m.total;
    m.eligible = m.total >= cls.evalMinChecks;
    return m;
  });
  rows.sort((a, b) => (b.eligible - a.eligible) || (b.avg - a.avg) || (b.top - a.top) || (b.total - a.total) || (a.no - b.no));
  rows.forEach((m, i) => {
    const p = rows[i - 1];
    if (!m.eligible) { m.rank = null; return; }
    m.rank = p && p.eligible && Math.abs(p.avg - m.avg) < 1e-9 && p.top === m.top ? p.rank : i + 1;
    m.excellent = m.rank <= cls.evalTopN;
  });
  return rows;
}

// ---------- 헬퍼 ----------

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail_(msg, code) {
  const e = new Error(msg);
  e.code = code || 'SERVER';
  throw e;
}

function sheet_(name) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    // 날짜·코드가 자동 변환되지 않도록 모든 칸을 텍스트 형식으로
    sh.getRange(1, 1, sh.getMaxRows(), SHEETS[name].length).setNumberFormat('@');
    sh.getRange(1, 1, 1, SHEETS[name].length).setValues([SHEETS[name]]).setFontWeight('bold');
    sh.setFrozenRows(1);
  } else if (sh.getLastColumn() < SHEETS[name].length) {
    // 앱 업데이트로 열이 추가된 경우 머리글을 보충
    sh.getRange(1, 1, sh.getMaxRows(), SHEETS[name].length).setNumberFormat('@');
    sh.getRange(1, 1, 1, SHEETS[name].length).setValues([SHEETS[name]]).setFontWeight('bold');
  }
  return sh;
}

function rows_(name) {
  const values = sheet_(name).getDataRange().getValues();
  const head = values.shift();
  const tz = Session.getScriptTimeZone();
  return values.map((r, i) => {
    const o = { _row: i + 2 };
    head.forEach((k, j) => {
      const v = r[j];
      o[k] = v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : String(v);
    });
    return o;
  });
}

function normEmail_(s) {
  return String(s || '').trim().toLowerCase();
}

function hash_(password, salt) {
  let h = salt + '|' + password;
  for (let i = 0; i < 300; i++) {
    h = Utilities.base64Encode(
      Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h + salt, Utilities.Charset.UTF_8));
  }
  return h;
}

// 관리자: ADMIN_EMAILS, 비어 있으면 가장 먼저 가입한 교사
function isAdmin_(email) {
  const list = settings_().adminEmails;
  if (list.length) return list.indexOf(email) >= 0;
  const first = rows_('Teachers')[0];
  return !!first && first.email === email;
}

function adminAuth_(req) {
  const email = auth_(req);
  if (!isAdmin_(email)) fail_('관리자만 사용할 수 있습니다.', 'FORBIDDEN');
  return email;
}

function checkApproved_(t) {
  if (t.status === 'pending') fail_('가입 승인을 기다리는 중입니다. 관리자가 승인하면 로그인할 수 있어요.', 'PENDING');
  if (t.status === 'rejected') fail_('가입이 승인되지 않은 계정입니다. 관리자에게 문의해 주세요. (' + CONTACT_EMAIL + ')', 'BAD');
}

// 관리자 아이디: 설정값, 비어 있으면 가장 먼저 가입한 교사
function adminEmails_() {
  const list = settings_().adminEmails;
  return list.length ? list : rows_('Teachers').slice(0, 1).map(t => t.email);
}

// 승인 요청 알림을 받는 메일: 관리자 콘솔에서 정한 주소, 없으면 관리자 아이디
function notifyEmails_() {
  const list = settings_().notifyEmails;
  return list.length ? list : adminEmails_();
}

// 서버 설정: 스크립트 속성(관리자 콘솔에서 저장, 코드에 드러나지 않음) → 없으면 코드 맨 위 상수
function settings_() {
  let props = {};
  try { props = PropertiesService.getScriptProperties().getProperties() || {}; } catch (e) { /* 권한 없음 */ }
  const stored = props.ADMIN_EMAILS != null || props.SIGNUP_CODE != null;
  return {
    adminEmails: (props.ADMIN_EMAILS != null ? parseJson_(props.ADMIN_EMAILS, []) : ADMIN_EMAILS).map(normEmail_).filter(Boolean),
    signupCode: props.SIGNUP_CODE != null ? props.SIGNUP_CODE : SIGNUP_CODE,
    notifyEmails: parseJson_(props.NOTIFY_EMAILS, []).map(normEmail_).filter(Boolean),
    stored,
  };
}

// ---------- 교사 계정 헬퍼 ----------

function clip_(v, n) {
  return String(v || '').trim().slice(0, n);
}

// 교사 한 줄 저장 (t 에 changes 를 반영해 전체 열을 씀)
function saveTeacher_(t, changes) {
  Object.keys(changes).forEach(k => { t[k] = changes[k]; });
  const data = SHEETS.Teachers.map(k => String(t[k] == null ? '' : t[k]));
  const sh = sheet_('Teachers');
  if (t._row) sh.getRange(t._row, 1, 1, data.length).setValues([data]);
  else { sh.appendRow(data); t._row = sh.getLastRow(); }
}

// 비밀번호 확인 + 연속 실패 잠금
function checkTeacherPassword_(email, password) {
  const t = findTeacher_(email);
  const now = new Date();
  if (t && t.lockedUntil && t.lockedUntil > now.toISOString()) {
    fail_('비밀번호를 여러 번 틀려 ' + LOGIN_LOCK_MINUTES + '분 동안 로그인이 잠겼습니다. 잠시 뒤 다시 하거나 비밀번호 찾기를 이용하세요.', 'BAD');
  }
  if (!t || hash_(password, t.salt) !== t.hash) {
    if (t) {
      const fails = Number(t.fails || 0) + 1;
      saveTeacher_(t, fails >= LOGIN_MAX_FAILS
        ? { fails: '0', lockedUntil: new Date(now.getTime() + LOGIN_LOCK_MINUTES * 60000).toISOString() }
        : { fails: String(fails) });
    }
    fail_('아이디 또는 비밀번호가 올바르지 않습니다.', 'BAD');
  }
  if (t.fails && t.fails !== '0') saveTeacher_(t, { fails: '0', lockedUntil: '' });
  return t;
}

function newApprovalCode_() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function uniqueClassCode_() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 50; i++) {
    let code = '';
    for (let j = 0; j < 6; j++) code += chars[Math.floor(Math.random() * chars.length)];
    if (!findClass_(code) && !aliasOf_(code)) return code;
  }
  fail_('학급 코드를 만들지 못했습니다. 다시 시도해 주세요.', 'SERVER');
}

function notifyApprovalRequest_(t, appUrl, again) {
  notifyAdmins_('[책임플러스] 교사 가입 승인 ' + (again ? '재요청' : '요청') + ': ' + t.name,
    t.name + ' 선생님(' + t.email + ')이 가입 승인을 ' + (again ? '다시 ' : '') + '요청했습니다.\n\n' +
    '소속 학교: ' + (t.school || '-') + '\n담당 학급: ' + (t.classInfo || '-') + '\n남긴 말: ' + (t.message || '-') +
    '\n\n관리자 콘솔(👑 관리자 → 교사 관리)에서 승인 또는 거절해 주세요.' + (appUrl ? '\n관리자 콘솔: ' + appUrl + '#admin' : ''));
}

function sendApprovalMail_(t, code, cls, appUrl) {
  return sendMail_(t.email, '[책임플러스] 교사 가입 승인 안내 (승인 코드 ' + code + ')',
    t.name + ' 선생님, 안녕하세요.\n책임플러스 교사 가입이 승인되었습니다.\n\n' +
    '■ 승인 코드: ' + code + '\n   처음 로그인할 때 한 번 입력합니다. (본인 확인용)\n' +
    (cls ? '■ 학급 코드: ' + cls.classCode + '  (' + cls.className + ')\n   학생들이 입장할 때 입력합니다. 학반 설정에서 학생 명단과 역할을 입력해 주세요.\n' : '') +
    '\n시작하기\n1. 앱에서 교사 → 로그인 (아이디·비밀번호 입력 후 승인 코드 입력)\n2. 내 학급의 「학반 설정」에서 학생 명단 → 역할 → 배정\n3. 학생들에게 앱 주소와 학급 코드 안내 (처음 비밀번호 1234)\n' +
    (appUrl ? '\n앱 주소: ' + appUrl : '') + '\n\n문의: ' + CONTACT_EMAIL);
}

function notifyAdmins_(subject, body) {
  notifyEmails_().forEach(to => sendMail_(to, subject, body));
}

// 메일 보내기 + 기록. 실패해도 앱 동작은 멈추지 않음
function sendMail_(to, subject, body) {
  let result = '성공';
  try {
    MailApp.sendEmail(to, subject, body);
  } catch (e) {
    result = '실패: ' + e.message;
  }
  try { sheet_('MailLog').appendRow([new Date().toISOString(), to, subject, result]); } catch (e) { /* 기록 실패는 무시 */ }
  return { ok: result === '성공', error: result === '성공' ? '' : result.slice(4) };
}

function findTeacher_(email) {
  return rows_('Teachers').find(r => r.email === email);
}

// 비밀번호를 바꾸고, 기존 로그인(다른 기기 포함)은 모두 만료
function setPassword_(email, password) {
  if (String(password || '').length < 6) fail_('비밀번호는 6자 이상이어야 합니다.', 'BAD');
  const t = findTeacher_(email);
  if (!t) fail_('가입되지 않은 아이디입니다: ' + email, 'NOT_FOUND');
  const salt = Utilities.getUuid();
  sheet_('Teachers').getRange(t._row, 3, 1, 2).setValues([[salt, hash_(password, salt)]]);
  const sessions = sheet_('Sessions');
  rows_('Sessions').filter(s => s.email === email).reverse()
    .forEach(s => sessions.getRange(s._row, 3).setValue('1970-01-01T00:00:00.000Z'));
}

function classesOf_(email) {
  return rows_('Classes').filter(r => r.teacherEmail === email).map(toClass_);
}

function newSession_(email) {
  const token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  sheet_('Sessions').appendRow([token, email, expires]);
  return token;
}

function auth_(req) {
  const s = req.token && rows_('Sessions').find(r => r.token === req.token);
  if (!s || s.expiresAt < new Date().toISOString()) {
    fail_('로그인이 만료되었습니다. 다시 로그인해 주세요.', 'AUTH');
  }
  return s.email;
}

function findClass_(code, allowOldCode) {
  code = String(code || '').trim().toUpperCase();
  const c = rows_('Classes').find(r => r.classCode === code);
  if (c || !allowOldCode) return c;
  const alias = aliasOf_(code);
  return alias ? rows_('Classes').find(r => r.classCode === alias.newCode) : undefined;
}

function aliasOf_(code) {
  return rows_('ClassAliases').find(a => a.oldCode === String(code || '').trim().toUpperCase());
}

function failNotFound_(code) {
  if (aliasOf_(code)) fail_('학급 코드가 바뀌었어요. 선생님께 새 학급 코드를 물어보세요.', 'NOT_FOUND');
  fail_('학급 코드를 찾을 수 없습니다.', 'NOT_FOUND');
}

// 시트의 한 열에서 학급 코드를 한 번에 바꿈
function replaceCode_(name, column, oldCode, newCode) {
  const sh = sheet_(name);
  const n = sh.getLastRow() - 1;
  if (n < 1) return 0;
  const col = SHEETS[name].indexOf(column) + 1;
  const range = sh.getRange(2, col, n, 1);
  let count = 0;
  const vals = range.getValues().map(r => {
    if (String(r[0]) === oldCode) { count++; return [newCode]; }
    return [r[0]];
  });
  if (count) range.setValues(vals);
  return count;
}

function parseJson_(s, def) {
  try { return s ? JSON.parse(s) : def; } catch (e) { return def; }
}

function toClass_(r) {
  const settings = parseJson_(r.settingsJson, {});
  return {
    classCode: r.classCode,
    className: r.className,
    teacherEmail: r.teacherEmail,
    students: parseJson_(r.studentsJson, []),
    inspectors: r.inspectors ? r.inspectors.split(',') : [],
    tasks: parseJson_(r.tasksJson, []),
    evalTopN: settings.evalTopN || 3,
    evalMinChecks: settings.evalMinChecks == null ? 3 : settings.evalMinChecks,
    showMemos: !!settings.showMemos,
    rolesChangedAt: r.rolesChangedAt || '',
    roleMonths: parseJson_(r.roleMonthsJson, {}),
    updatedAt: r.updatedAt,
  };
}

function clampInt_(v, min, max, def) {
  const n = parseInt(v, 10);
  return isNaN(n) ? def : Math.min(max, Math.max(min, n));
}

// 역할 배정을 사람이 읽을 수 있는 글로 (RoleHistory 시트용). 아무도 배정되지 않았으면 ''
function rolesText_(tasks, students) {
  const nameOf = no => {
    const s = (students || []).find(x => x.no === String(no));
    return no + '번' + (s && s.name ? ' ' + s.name : '');
  };
  const parts = (tasks || [])
    .filter(t => (t.assigneeNos || []).length)
    .map(t => t.name + ': ' + t.assigneeNos.map(nameOf).join(', '));
  return parts.join(' / ');
}
