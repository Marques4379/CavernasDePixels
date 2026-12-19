// Testes da V7 no Chromium com um backend Firebase SIMULADO (REST). Não toca no Firebase real.
const { chromium } = require('playwright');
const fs = require('fs');
const HTML_PATH = process.argv[2];
const SHOTS = process.argv[3] || '.';
const RAW = fs.readFileSync(HTML_PATH, 'utf8');
const CFG = RAW.replace('COLE_AQUI_A_API_KEY', 'TESTKEY').replace('COLE_AQUI_O_PROJECT_ID', 'test-proj');
const ORIGIN = 'https://appassets.androidplatform.net';
const PAGE = ORIGIN + '/assets/index.html';

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS', m) } else { fail++; console.log('  FAIL', m) } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 6000) { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(80) } return false }

// ---------- backend simulado (formatos documentados do Firebase Auth / Firestore REST) ----------
function mkBackend() {
  const B = { users: {}, tokens: {}, refresh: {}, docs: {}, log: [], n: 0, fsMode: null, rtDead: false };
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS' };
  const json = (route, status, obj) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(obj) });
  const err = (route, status, message) => json(route, status, { error: { code: status, message } });
  B.issue = (uid, email) => {
    const idt = 'idt_' + (++B.n), rt = 'rt_' + (++B.n);
    B.tokens[idt] = { uid, ok: true }; B.refresh[rt] = uid;
    return { idToken: idt, refreshToken: rt, localId: uid, email, expiresIn: '3600' };
  };
  B.handler = async (route, req) => {
    const u = new URL(req.url()), m = req.method(), body = req.postData() || '';
    if (u.origin === ORIGIN) return route.fulfill({ status: 200, contentType: 'text/html', body: B.html });
    if (m === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    B.log.push({ m, url: req.url(), host: u.host, hdr: req.headers(), body });
    if (u.host === 'identitytoolkit.googleapis.com') {
      if (u.searchParams.get('key') !== 'TESTKEY') return err(route, 400, 'API key not valid. Please pass a valid API key.');
      const act = u.pathname.split(':').pop(), b = JSON.parse(body || '{}');
      if (act === 'signUp') {
        if (!/^\S+@\S+\.\S+$/.test(b.email)) return err(route, 400, 'INVALID_EMAIL');
        if ((b.password || '').length < 6) return err(route, 400, 'WEAK_PASSWORD : Password should be at least 6 characters');
        if (B.users[b.email]) return err(route, 400, 'EMAIL_EXISTS');
        const uid = 'uid' + (++B.n); B.users[b.email] = { uid, pw: b.password };
        return json(route, 200, B.issue(uid, b.email));
      }
      if (act === 'signInWithPassword') {
        const us = B.users[b.email];
        if (!us || us.pw !== b.password) return err(route, 400, 'INVALID_LOGIN_CREDENTIALS');
        return json(route, 200, B.issue(us.uid, b.email));
      }
      if (act === 'sendOobCode') { B.reset = b; return json(route, 200, { email: b.email }) }
      return err(route, 400, 'OPERATION_NOT_ALLOWED');
    }
    if (u.host === 'securetoken.googleapis.com') {
      const f = new URLSearchParams(body);
      if (B.rtDead || f.get('grant_type') !== 'refresh_token' || !B.refresh[f.get('refresh_token')]) return err(route, 400, 'TOKEN_EXPIRED');
      const uid = B.refresh[f.get('refresh_token')], t = B.issue(uid, '');
      return json(route, 200, { access_token: t.idToken, expires_in: '3600', token_type: 'Bearer', refresh_token: t.refreshToken, id_token: t.idToken, user_id: uid, project_id: '1' });
    }
    if (u.host === 'firestore.googleapis.com') {
      if (B.fsMode === 'net') return route.abort('failed');
      if (B.fsMode === 403) return err(route, 403, 'Missing or insufficient permissions.');
      const mm = decodeURIComponent(u.pathname).match(/^\/v1\/projects\/test-proj\/databases\/\(default\)\/documents\/users\/([^/]+)$/);
      if (!mm) return err(route, 404, 'bad path');
      const tk = (req.headers()['authorization'] || '').replace('Bearer ', ''), tinfo = B.tokens[tk];
      if (!tinfo || !tinfo.ok) return err(route, 401, 'Request had invalid authentication credentials.');
      if (tinfo.uid !== mm[1]) return err(route, 403, 'Missing or insufficient permissions.');
      if (m === 'GET') { const d = B.docs[mm[1]]; return d ? json(route, 200, { name: 'x', fields: d }) : err(route, 404, 'Document not found') }
      if (m === 'PATCH') {
        const f = JSON.parse(body).fields, keys = Object.keys(f).sort();
        if (JSON.stringify(keys) !== '["save","t","v"]' || typeof f.save.stringValue !== 'string' || typeof f.t.integerValue !== 'string') return err(route, 400, 'regras: formato inválido');
        B.docs[mm[1]] = f; return json(route, 200, { name: 'x', fields: f });
      }
    }
    return err(route, 404, 'unmocked ' + req.url());
  };
  return B;
}
const patches = B => B.log.filter(l => l.m === 'PATCH');
async function launch(browser, B, html) {
  B.html = html;
  const ctx = await browser.newContext({ viewport: { width: 800, height: 360 } });
  const errors = []; ctx.errors = errors;
  await ctx.route(/appassets\.androidplatform\.net|googleapis\.com/, B.handler);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  // "Failed to load resource" = respostas 404/queda de rede que o próprio teste simula de propósito; qualquer outro erro conta.
  page.on('console', m => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()) });
  return { ctx, page };
}
const reload = async page => { await page.goto(PAGE); await waitTitle(page) };
const waitTitle = page => page.waitForFunction(() => getComputedStyle(document.getElementById('tmn')).display === 'flex', null, { timeout: 15000 });
const msg = page => page.evaluate(() => document.getElementById('tm').textContent);
const ls = (page, k) => page.evaluate(k => localStorage.getItem(k), k);
const lsKeys = page => page.evaluate(() => Object.keys(localStorage));

(async () => {
  const browser = await chromium.launch();

  console.log('\n[T0] Sem configuração do Firebase (placeholders): só perfis locais, como na V6');
  {
    const B = mkBackend(); const { ctx, page } = await launch(browser, B, RAW);
    await page.goto(PAGE); await waitTitle(page);
    ok(await page.isHidden('#tcw'), 'botão "JOGAR ONLINE" escondido');
    ok(await page.isVisible('#tnf'), 'aviso "Nuvem não configurada" visível');
    ok((await page.textContent('#tof')) === 'JOGAR', 'botão principal vira "JOGAR"');
    await page.click('#tof');
    await page.fill('#tn', 'ana'); await page.fill('#tp', '123'); await page.click('#tfm .go');
    ok(await page.evaluate(() => getComputedStyle(document.getElementById('ts')).display === 'none' && open === false), 'perfil local criado e jogo iniciado');
    await page.evaluate(() => { p.coin = 77; save() });
    const raw = JSON.parse(await ls(page, 'cavernas:perfil:ana'));
    ok(raw.p.coin === 77 && raw.pw === '123' && raw.depth === 1, 'save local no formato da V6 (pw, t, depth, inv, p)');
    await reload(page); await page.click('#tof'); await page.fill('#tn', 'ana'); await page.fill('#tp', '9'); await page.click('#tfm .go');
    ok((await msg(page)) === 'Senha incorreta.', 'senha errada é recusada');
    await page.fill('#tp', '123'); await page.click('#tfm .go');
    ok(await page.evaluate(() => p.coin) === 77, 'login do perfil local restaura o progresso (coin=77)');
    ok(B.log.length === 0, 'nenhuma requisição ao Firebase foi feita (' + B.log.length + ')');
    ok(ctx.errors.length === 0, 'sem erros de JS' + (ctx.errors.length ? ': ' + ctx.errors.join(' | ') : ''));
    await ctx.close();
  }

  console.log('\n[T1-T4,T9] Conta Firebase (backend simulado), mesmo aparelho/contexto');
  const B = mkBackend(); const { ctx, page } = await launch(browser, B, CFG);
  await page.goto(PAGE); await waitTitle(page);
  ok(await page.isVisible('#tcw') && await page.isHidden('#tnf'), 'configurado: aparece "JOGAR ONLINE"');
  await page.screenshot({ path: SHOTS + '/01-titulo.png' });
  await page.click('#tcw');
  await page.fill('#te', 'nao-e-email'); await page.fill('#tq', 'secret1'); await page.click('#tcl .go');
  ok((await msg(page)) === 'Digite um e-mail válido.', 'e-mail inválido barrado antes de chamar a rede');
  await page.fill('#te', 'a@b.com'); await page.fill('#tq', '123'); await page.click('#tcl .row button:nth-child(2)');
  ok((await msg(page)).includes('6 ou mais') && B.log.length === 0, 'senha curta barrada localmente, sem requisição');
  ok((await page.evaluate(() => authErr({ error: { message: 'WEAK_PASSWORD : Password should be at least 6 characters' } }))).includes('6 ou mais'), 'erro WEAK_PASSWORD do servidor é traduzido');
  await page.screenshot({ path: SHOTS + '/02-form-nuvem.png' });
  const fit = await page.evaluate(() => ({ voltar: [...document.querySelectorAll('#tcl button')].pop().getBoundingClientRect().bottom, msg: document.getElementById('tm').getBoundingClientRect().bottom, top: document.querySelector('#ts h1').getBoundingClientRect().top, vh: innerHeight }));
  ok(fit.voltar <= fit.vh && fit.msg <= fit.vh && fit.top >= 0, 'formulário de conta cabe inteiro em 800x360 sem rolar ' + JSON.stringify(fit));

  await page.fill('#tq', 'secret1'); await page.click('#tcl .row button:nth-child(2)'); // Criar conta
  ok(await until(() => page.evaluate(() => getComputedStyle(document.getElementById('ts')).display === 'none' && open === false)), 'criar conta entra no jogo');
  const uid = B.users['a@b.com'] && B.users['a@b.com'].uid;
  ok(!!uid, 'conta criada no servidor simulado (' + uid + ')');
  ok(await until(() => !!B.docs[uid]), 'documento users/{uid} criado no primeiro login');
  let pt = patches(B)[0];
  ok(pt && JSON.stringify(new URL(pt.url).searchParams.getAll('updateMask.fieldPaths').sort()) === '["save","t","v"]', 'PATCH com updateMask save,t,v');
  ok(pt && /^Bearer idt_/.test(pt.hdr['authorization']), 'PATCH leva Authorization: Bearer <idToken>');
  ok(pt && pt.url.includes('/projects/test-proj/databases/(default)/documents/users/' + uid), 'caminho users/{uid} correto');
  const d0 = JSON.parse(B.docs[uid].save.stringValue);
  ok(d0.depth === 1 && d0.p && d0.inv && B.docs[uid].v.integerValue === '7' && /^\d+$/.test(B.docs[uid].t.integerValue), 'documento tem save(JSON), t(inteiro) e v=7');
  ok(!!(await ls(page, 'cavernas:nuvem:' + uid)), 'backup local da conta gravado (cavernas:nuvem:uid)');
  const everything = JSON.stringify(await page.evaluate(() => ({ ...localStorage }))) + JSON.stringify(B.docs);
  ok(!everything.includes('secret1'), 'a senha NÃO aparece em localStorage nem no Firestore');
  const sess = JSON.parse(await ls(page, 'cavernas:conta'));
  ok(sess.uid === uid && sess.rt && !sess.pw && !sess.idt, 'sessão guardada = uid, e-mail e refresh token (sem senha, sem idToken)');
  await page.screenshot({ path: SHOTS + '/03-jogo-logado.png' });

  // sincronização periódica e limite de taxa
  await page.evaluate(() => { p.coin = 500; save(); cld.last = 0 });
  await page.evaluate(() => cloudSync(false));
  ok(await until(() => JSON.parse(B.docs[uid].save.stringValue).p.coin === 500), 'mudança é enviada à nuvem (coin=500)');
  const n1 = patches(B).length;
  await page.evaluate(() => { p.coin = 501; save() }); await page.evaluate(() => cloudSync(false)); await sleep(400);
  ok(patches(B).length === n1, 'limite de taxa: 2º envio dentro de 60 s NÃO vai à rede');
  await page.evaluate(() => { p.coin = 502; save() }); await page.evaluate(() => cloudSync(false)); await sleep(300);
  const n2 = patches(B).length;
  await page.evaluate(() => { cld.last = Date.now() - 6000; window.__cvSaveNow() }); // o que o Android chama no onPause
  ok(await until(() => patches(B).length > n2) && JSON.parse(B.docs[uid].save.stringValue).p.coin === 502, '__cvSaveNow() (hook do onPause) grava local e envia à nuvem');

  // salvar e sair
  await page.evaluate(() => { p.coin = 600; });
  await page.evaluate(() => sair());
  ok(await until(async () => (await msg(page)) === 'Jogo salvo!'), '"Salvar e sair" volta ao título com "Jogo salvo!"');
  ok(JSON.parse(B.docs[uid].save.stringValue).p.coin === 600, 'sair envia o estado final à nuvem (coin=600)');

  // T2: reabrir o app
  console.log('\n[T2] Reabrir: sessão guardada');
  await reload(page);
  const lbl = await page.textContent('#tcb');
  ok(lbl === 'Continuar: a@b.com', 'título mostra "' + lbl + '"');
  const before = B.log.length;
  await page.click('#tcb');
  ok(await until(() => page.evaluate(() => open === false && getComputedStyle(document.getElementById('ts')).display === 'none')), 'Continuar entra sem pedir senha');
  ok(await page.evaluate(() => p.coin) === 600, 'progresso restaurado (coin=600)');
  ok(B.log.slice(before).some(l => l.host === 'securetoken.googleapis.com'), 'token foi renovado via refresh token (idToken não é guardado)');
  await page.evaluate(() => sair());
  await until(async () => (await msg(page)) === 'Jogo salvo!');

  // T3: nuvem mais nova que o aparelho
  console.log('\n[T3] Conflito: nuvem mais nova');
  {
    const f = B.docs[uid]; const sv = JSON.parse(f.save.stringValue); sv.p.coin = 9999;
    B.docs[uid] = { save: { stringValue: JSON.stringify(sv) }, t: { integerValue: String(Date.now() + 1e6) }, v: { integerValue: '7' } };
    await reload(page); await page.click('#tcb');
    await until(() => page.evaluate(() => open === false && getComputedStyle(document.getElementById('ts')).display === 'none'));
    ok(await page.evaluate(() => p.coin) === 9999, 'usa o progresso da nuvem (coin=9999)');
    const prev = JSON.parse(await ls(page, 'cavernas:nuvem:' + uid + ':anterior'));
    ok(prev && prev.p.coin === 600, 'versão descartada do aparelho guardada em ":anterior" (coin=600)');
    await page.evaluate(() => sair()); await until(async () => (await msg(page)) === 'Jogo salvo!');
  }
  // T4: aparelho mais novo que a nuvem
  console.log('\n[T4] Conflito: aparelho mais novo');
  {
    const f = B.docs[uid]; const sv = JSON.parse(f.save.stringValue); sv.p.coin = 1;
    B.docs[uid] = { save: { stringValue: JSON.stringify(sv) }, t: { integerValue: '1000' }, v: { integerValue: '7' } };
    await reload(page); await page.click('#tcb');
    await until(() => page.evaluate(() => open === false && getComputedStyle(document.getElementById('ts')).display === 'none'));
    ok(await page.evaluate(() => p.coin) === 9999, 'usa o progresso do aparelho (coin=9999)');
    ok(await until(() => JSON.parse(B.docs[uid].save.stringValue).p.coin === 9999), 'e o envia à nuvem, substituindo a versão antiga');
    ok(JSON.parse(await ls(page, 'cavernas:nuvem:' + uid + ':anterior')).p.coin === 1, 'a versão antiga da nuvem fica em ":anterior"');
  }

  // T5: sem internet
  console.log('\n[T5] Sem conexão com a nuvem');
  {
    await page.evaluate(() => sair()); await until(async () => (await msg(page)) === 'Jogo salvo!');
    B.fsMode = 'net'; await reload(page); await page.click('#tcb');
    ok(await until(() => page.evaluate(() => open === false && getComputedStyle(document.getElementById('ts')).display === 'none')), 'sem rede + com backup local: o jogo abre');
    ok(await page.evaluate(() => p.coin) === 9999 && (await page.evaluate(() => say.toString() && mm.textContent)).includes('Sem conexão'), 'usa o backup local e avisa o jogador');
    const np = patches(B).length; B.fsMode = null;
    await page.evaluate(() => { p.coin = 1234; save(); return cloudSync(2) }); await sleep(500);
    ok(patches(B).length === np, 'em modo sem conexão NÃO envia nada (evita sobrescrever a nuvem às cegas)');
    await page.evaluate(() => sair()); await until(async () => (await msg(page)) === 'Jogo salvo!');
    // sem backup local nenhum
    await page.evaluate(uid => localStorage.removeItem('cavernas:nuvem:' + uid), uid);
    B.fsMode = 'net'; await reload(page); await page.click('#tcb');
    await until(async () => (await msg(page)).includes('Sem conexão e sem backup'));
    ok((await msg(page)).includes('Sem conexão e sem backup') && await page.evaluate(() => getComputedStyle(document.getElementById('ts')).display !== 'none'), 'sem rede e sem backup: NÃO inicia jogo novo (evita apagar progresso da nuvem)');
    B.fsMode = null;
    await page.click('#tcb');
    ok(await until(() => page.evaluate(() => open === false && getComputedStyle(document.getElementById('ts')).display === 'none')) && await page.evaluate(() => p.coin) === 9999, 'com a rede de volta, carrega da nuvem (coin=9999)');
    await page.evaluate(() => sair()); await until(async () => (await msg(page)) === 'Jogo salvo!');
  }

  // T6: token expirado e sessão revogada
  console.log('\n[T6] Token expirado / sessão revogada');
  {
    await reload(page); await page.click('#tcb');
    await until(() => page.evaluate(() => open === false && getComputedStyle(document.getElementById('ts')).display === 'none'));
    Object.values(B.tokens).forEach(t => t.ok = false); // servidor passa a recusar todos os idTokens atuais
    const r0 = B.log.filter(l => l.host === 'securetoken.googleapis.com').length;
    await page.evaluate(() => { p.coin = 4242; save(); cld.last = 0; return cloudSync(false) });
    ok(await until(() => JSON.parse(B.docs[uid].save.stringValue).p.coin === 4242), '401 do Firestore → renova o token e repete o envio com sucesso');
    ok(B.log.filter(l => l.host === 'securetoken.googleapis.com').length === r0 + 1, 'exatamente 1 renovação de token');
    // sessão revogada
    B.rtDead = true; Object.values(B.tokens).forEach(t => t.ok = false);
    await page.evaluate(() => { p.coin = 4343; save(); cld.last = 0; return cloudSync(false) }); await sleep(500);
    ok((await page.textContent('#cl')).includes('sessão expirada') && (await ls(page, 'cavernas:conta')) === null, 'refresh token inválido: avisa "sessão expirada" e apaga a sessão guardada');
    ok(JSON.parse(await ls(page, 'cavernas:nuvem:' + uid)).p.coin === 4343, 'o backup local continua sendo gravado (coin=4343)');
    B.rtDead = false;
    await page.evaluate(() => sair()); await sleep(300);
  }

  // T7/T8: erros
  console.log('\n[T7/T8] Erros de regras e de login');
  {
    await reload(page);
    ok(await page.isHidden('#tcb') && await page.isVisible('#tcw'), 'sem sessão guardada: volta a mostrar "JOGAR ONLINE"');
    await page.click('#tcw'); await page.fill('#te', 'a@b.com'); await page.fill('#tq', 'errada1'); await page.click('#tcl .go');
    await until(async () => (await msg(page)).length > 0 && (await msg(page)) !== 'Conectando...');
    ok((await msg(page)) === 'E-mail ou senha incorretos.', 'senha errada → "E-mail ou senha incorretos."');
    await page.fill('#tq', 'secret1'); await page.click('#tcl .row button:nth-child(2)');
    await until(async () => (await msg(page)) !== 'Conectando...');
    ok((await msg(page)).includes('já tem conta'), 'criar conta com e-mail existente → "já tem conta"');
    await page.click('#tcl .sm'); await until(async () => (await msg(page)).includes('redefinir'));
    ok(B.reset && B.reset.requestType === 'PASSWORD_RESET' && B.reset.email === 'a@b.com', 'Esqueci a senha envia PASSWORD_RESET');
    B.fsMode = 403; await page.click('#tcl .go');
    await until(async () => (await msg(page)).includes('regras'));
    ok((await msg(page)).includes('negou o acesso') && await page.evaluate(() => getComputedStyle(document.getElementById('ts')).display !== 'none'), '403 do Firestore: mensagem clara e o jogo NÃO inicia');
    B.fsMode = null;
  }

  // T9: duas contas no mesmo aparelho
  console.log('\n[T9] Isolamento entre contas');
  {
    await page.fill('#te', 'c@d.com'); await page.fill('#tq', 'outra123'); await page.click('#tcl .row button:nth-child(2)');
    await until(() => page.evaluate(() => open === false && getComputedStyle(document.getElementById('ts')).display === 'none'));
    ok(await page.evaluate(() => p.coin) === 0 && await page.evaluate(() => depth) === 1, 'segunda conta começa do zero (não herda a primeira)');
    const uid2 = B.users['c@d.com'].uid;
    ok((await lsKeys(page)).includes('cavernas:nuvem:' + uid) && (await lsKeys(page)).includes('cavernas:nuvem:' + uid2), 'cada conta tem seu próprio backup local');
    ok(await until(() => !!B.docs[uid2]) && JSON.parse(B.docs[uid].save.stringValue).p.coin !== undefined, 'cada conta grava no próprio documento');
    await page.evaluate(() => sair()); await until(async () => (await msg(page)) === 'Jogo salvo!');
    await page.click('#tso'); // Trocar de conta
    ok(await page.isHidden('#tcb') && (await ls(page, 'cavernas:conta')) === null, '"Trocar de conta" apaga a sessão, mantém backups');
  }

  // T10: perfil local convive com a conta
  console.log('\n[T10] Perfil local continua funcionando com Firebase ligado');
  {
    const n = B.log.length;
    await page.click('#tof'); await page.fill('#tn', 'bob'); await page.fill('#tp', '7'); await page.click('#tfm .go');
    ok(await page.evaluate(() => pfl.kind === 'local' && open === false), 'perfil local abre normalmente');
    await page.evaluate(() => { p.coin = 5; save() });
    ok(!!(await ls(page, 'cavernas:perfil:bob')) && B.log.length === n, 'grava só localmente; nenhuma requisição à nuvem');
    await page.evaluate(() => sair()); await sleep(300);
  }
  ok(await page.evaluate(() => now > 0), 'loop do jogo roda (now=' + (await page.evaluate(() => now.toFixed(1))) + ')');
  ok(ctx.errors.length === 0, 'sem erros de JS durante todos os testes' + (ctx.errors.length ? ': ' + ctx.errors.slice(0, 3).join(' | ') : ''));
  await ctx.close();

  // layout em tela pequena (landscape de celular), com teclado simulado por viewport baixo
  {
    const B2 = mkBackend(); const { ctx: c2, page: p2 } = await launch(browser, B2, CFG);
    await p2.setViewportSize({ width: 640, height: 300 }); await p2.goto(PAGE); await waitTitle(p2); await p2.click('#tcw');
    await p2.screenshot({ path: SHOTS + '/04-form-640x300.png' });
    await p2.setViewportSize({ width: 640, height: 170 }); // ~ altura com teclado aberto
    const reach = await p2.evaluate(() => { const ts = document.getElementById('ts'); ts.scrollTop = 0; const h = document.querySelector('#ts h1').getBoundingClientRect().top; ts.scrollTop = ts.scrollHeight; const b = [...document.querySelectorAll('#tcl button')].pop().getBoundingClientRect().bottom; return { h1TopAt0: h, lastBtnBottom: b, vh: innerHeight, scrollable: ts.scrollHeight > ts.clientHeight } });
    ok(reach.h1TopAt0 >= 0 && reach.lastBtnBottom <= reach.vh + 1, 'viewport 640x170: título e último botão alcançáveis rolando (' + JSON.stringify(reach) + ')');
    await c2.close();
  }

  await browser.close();
  console.log(`\nRESULTADO: ${pass} ok, ${fail} falhas`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERRO NO TESTE:', e); process.exit(2) });
