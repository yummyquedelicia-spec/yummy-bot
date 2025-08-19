/* ===================== YUMMY BOT – PT padrão / PT+ES / MÍDIA POR PASTA / RESET 60min / SILÊNCIO INVÁLIDOS ===================== */
const qrcode = require('qrcode-terminal');
const { Client, LocalAuth, List, MessageMedia } = require('whatsapp-web.js');
const fs = require('fs');
const path = require('path');

/* ------------ AUTENTICAÇÃO PERSISTENTE (sem reescanear QR) ------------ */
const client = new Client({
  authStrategy: new LocalAuth({
    clientId: 'yummy',
    dataPath: path.join(__dirname, 'wwebjs-session')
  }),
  puppeteer: { headless: true, args: ['--no-sandbox'] }
});

/* ------------ CONFIG ------------ */
const VERBOSE_LOGS = true;
const TYPING_MS = 1000;                  // simular digitação ~1s
const GREET_COOLDOWN_MS = 10 * 1000;     // teste (depois mude p/ 30*60*1000)
const MENU_COOLDOWN_MS  = 1000;          // pode abrir menu a cada 1s
const HANDOFF_MINUTES   = 15;            // aguardar atendente
const INACTIVITY_LIMIT  = 60 * 60 * 1000;// 60 min para reset automático

// 🔇 Controle de mensagens inválidas
const IGNORE_INVALID = true;             // se true, não responde a mensagens fora das opções
const INVALID_HINT_COOLDOWN_MS = 0;      // 0 = nunca lembrar; ex.: 60000 para 1 lembrete por minuto

const INFO = {
  nome: 'Yummy! Que Delícia!',
  tel:  '65 9610-6458',
  area_texto: 'Cuiabá - MT (Entrega e retirada)',
  endereco_loja: 'R. Nestor de Lara Pinto, 349-341 - Chácara dos Pinheiros, Cuiabá - MT, 78080-060'
};

/* ------------ HELPERS ------------ */
const sleep = (ms)=>new Promise(r=>setTimeout(r,ms));
const norm  =(t='')=>t.toString().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
const clean  =(s='')=>s.replace(/[^A-Za-zÀ-ÿ\'\- ]/g,'').trim();
const firstWord = (s='') => s.split(/\s+/)[0] || '';
async function sendTyping(chat){ await chat.sendStateTyping(); await sleep(TYPING_MS); }
async function sendWithTyping(chat, payload, opts){ await sendTyping(chat); return chat.sendMessage(payload, opts); }
function t(lang, pt, es){ return lang==='es'?es:pt; }

/* ------------ MÍDIA (pastas por categoria) ------------ */
// Estrutura esperada:
// media/
//   marmitas/  salgados/  picoles/  donuts/  productos/  endereco/  atendente/
const MEDIA_DIR = path.join(__dirname, 'media');
const MEDIA_FOLDERS = {
  marmitas:  'marmitas',
  salgados:  'salgados',
  picoles:   'picoles',
  donuts:    'donuts',
  productos: 'productos',
  endereco:  'endereco',
  atendente: 'atendente'
};
const MEDIA_EXTS = ['.jpg', '.jpeg', '.png', '.webp'];

// Lista caminhos das imagens (mais novas primeiro)
function listImagesForCategory(category){
  try{
    const folder = MEDIA_FOLDERS[category];
    if (!folder) return [];
    const full = path.join(MEDIA_DIR, folder);
    const files = fs.readdirSync(full, { withFileTypes: true })
      .filter(d => d.isFile())
      .map(d => d.name)
      .filter(name => MEDIA_EXTS.some(ext => name.toLowerCase().endsWith(ext)))
      .map(name => {
        const p = path.join(full, name);
        const t = fs.statSync(p).mtimeMs;
        return { p, t };
      })
      .sort((a,b)=> b.t - a.t)
      .map(x => x.p);
    return files;
  }catch(e){
    if (VERBOSE_LOGS) console.log(`[MIDIA] pasta ausente/vazia para ${category}`);
    return [];
  }
}

/* ------------ CARDÁPIO (default + menu.json opcional) ------------ */
const MENU_DEFAULT = {
  salgados: [
    'Dedinho de queijo (Tequeños) – 6 un',
    'Pastel de queijo',
    'Pastel de carne moída',
    'Pastel de frango com catupiry',
    'Pastel de calabresa acebolada'
  ],
  picoles: [],
  productos: [ 'Harina PAN', 'Em breve teremos mais / Pronto tendremos más' ]
};
function loadMenu(){
  const p = path.join(__dirname,'menu.json');
  try{ const j=JSON.parse(fs.readFileSync(p,'utf8')); if(j && typeof j==='object') return { ...MENU_DEFAULT, ...j }; }catch{}
  return MENU_DEFAULT;
}
let MENU = loadMenu();

/* ------------ SESSÕES ------------ */
const STORE_FILE = path.join(__dirname,'sessions.json');
function loadStore(){ try{ return JSON.parse(fs.readFileSync(STORE_FILE,'utf8')); }catch{ return {}; } }
function saveStore(){ fs.writeFileSync(STORE_FILE, JSON.stringify(store,null,2)); }
const store = loadStore();  // { chatId: { lang, name, askedLang, askedName, greetedAt,lastMenuAt,handoffUntil,lastInvalidHintAt } }
function sess(id){
  if (!store[id]) store[id] = { 
    lang:'pt', name:null, askedLang:false, askedName:false,
    greetedAt:0, lastMenuAt:0, handoffUntil:0,
    lastInvalidHintAt:0 // para lembrete eventual de inválidos
  };
  return store[id];
}

/* ------------ TEXTOS ------------ */
const TXT = {
  askLangPT: 'Olá! 👋 Bem-vindo à *Yummy! Que Delícia!*.\nPrefere falar em *PT* ou *ES*?',
  askLangES: '¡Hola! 👋 Bienvenido a *Yummy! Que Delicia!*.\n¿Prefieres *ES* o *PT*?',
  askName:   (lang)=> t(lang,'Legal! E qual é o seu *nome*? (ex.: Maria)','¡Perfecto! Dime tu *nombre* (ej.: Juan)'),
  hi:        (lang,n)=> t(lang,`Olá, ${n}! 👋 Eu sou o assistente da *${INFO.nome}*.`,`¡Hola, ${n}! 👋 Soy el asistente de *${INFO.nome}*.`),
  hint:      (lang)=> t(lang,'Você pode tocar no menu **ou** digitar: *1–7*, *A–G* ou o *nome* da opção.','Puedes tocar el menú **o** escribir: *1–7*, *A–G* o el *nombre* de la opción.'),
  area:      (lang)=> t(lang,`📍 *Área*: ${INFO.area_texto}\nDiga o *endereço/bairro* e se é *Entrega* ou *Retirada*.`,`📍 *Área*: ${INFO.area_texto}\nDime el *barrio/dirección* y si es *Entrega* o *Retiro*.`),
  afterCat:  (lang)=> t(lang,'Em breve entraremos em contato para esclarecer suas dúvidas. Já pode adiantar o *endereço/bairro* e o *tipo de pagamento* (*Pix*, *dinheiro* ou *cartão*).','En breve nos pondremos en contacto. Puedes adelantar la *dirección/barrio* y el *tipo de pago* (*Pix*, *efectivo* o *tarjeta*).'),
  entrega:   (lang)=> t(lang,`Nosso endereço: *${INFO.endereco_loja}*`,`Nuestra dirección: *${INFO.endereco_loja}*`),
  handoff:   (lang)=> t(lang,'Vou te passar para um *atendente humano*. Por favor, *aguarde* 🙌\nPara voltar ao menu, digite *menu*.','Te paso con un *atendente humano*. Por favor, *aguarda* 🙌\nPara volver al menú, escribe *menú*.'),
  reopen:    (lang)=> t(lang,'Menu aberto novamente.','Menú abierto nuevamente.'),
  navHint:   (lang)=> t(lang,'\n\n🔙 Digite *0* para voltar ao *menu anterior*.\n🏠 Digite *menu* para voltar ao *menu inicial*.','\n\n🔙 Escribe *0* para volver al *menú anterior*.\n🏠 Escribe *menú* para volver al *menú inicial*.')
};

/* ------------ UI (List) ------------ */
function mainMenu(lang, name=''){
  const title = t(lang,`Como posso ajudar${name?`, ${name}`:''}?`,`¿Cómo puedo ayudarte${name?`, ${name}`:''}?`);
  const btn   = t(lang,'Ver opções','Ver opciones');
  const rows = [
    { rowId:'marmitas',   title: t(lang,'1️⃣/A️⃣ 🍛 Marmitas do dia','1️⃣/A️⃣ 🍛 Marmitas del día') },
    { rowId:'salgados',   title: t(lang,'2️⃣/B️⃣ 🥟 Salgados & Tequeños','2️⃣/B️⃣ 🥟 Salgados & Tequeños') },
    { rowId:'picoles',    title: t(lang,'3️⃣/C️⃣ 🍧 Picolés / Paletas','3️⃣/C️⃣ 🍧 Paletas / Picolés') },
    { rowId:'donuts',     title: t(lang,'4️⃣/D️⃣ 🍩 Donuts','4️⃣/D️⃣ 🍩 Donas') },
    { rowId:'productos',  title: t(lang,'5️⃣/E️⃣ 🇻🇪 Productos Venezolanos','5️⃣/E️⃣ 🇻🇪 Productos Venezolanos') },
    { rowId:'endereco',   title: t(lang,'6️⃣/F️⃣ 📍 Endereço para entrega','6️⃣/F️⃣ 📍 Dirección de entrega') },
    { rowId:'atendente',  title: t(lang,'7️⃣/G️⃣ 🕓 Aguardar atendente','7️⃣/G️⃣ 🕓 Esperar atendente') }
  ];
  return new List(title, btn, [{ title: t(lang,'Menu principal','Menú principal'), rows }], title);
}

/* ------------ CLIENT ------------ */
client.on('qr', qr => { qrcode.generate(qr,{small:true}); console.log('[QR] Escaneie no WhatsApp.'); });
client.on('ready', ()=>console.log('✅ WhatsApp conectado.'));
process.on('unhandledRejection', e=>console.error('[Promise rejeitada]', e));
process.on('uncaughtException', e=>console.error('[Exceção não tratada]', e));
client.initialize();

/* ------------ MENU (sempre texto + tenta List) ------------ */
async function sendMenuWithFallback(chat, lang, name){
  const txt =
    t(lang,`Menu principal${name?`, ${name}`:''}:\n`,`Menú principal${name?`, ${name}`:''}:\n`) +
    (lang==='es'
      ? '1️⃣/A️⃣ 🍛 Marmitas del día\n2️⃣/B️⃣ 🥟 Salgados & Tequeños\n3️⃣/C️⃣ 🍧 Paletas / Picolés\n4️⃣/D️⃣ 🍩 Donas\n5️⃣/E️⃣ 🇻🇪 Productos Venezolanos\n6️⃣/F️⃣ 📍 Dirección de entrega\n7️⃣/G️⃣ 🕓 Esperar atendente\n\nEscribe el *número*, la *letra* o el *nombre* de la opción.'
      : '1️⃣/A️⃣ 🍛 Marmitas do dia\n2️⃣/B️⃣ 🥟 Salgados & Tequeños\n3️⃣/C️⃣ 🍧 Picolés / Paletas\n4️⃣/D️⃣ 🍩 Donuts\n5️⃣/E️⃣ 🇻🇪 Productos Venezolanos\n6️⃣/F️⃣ 📍 Endereço para entrega\n7️⃣/G️⃣ 🕓 Aguardar atendente\n\nDigite o *número*, a *letra* ou o *nome* da opção.');
  await sendWithTyping(chat, txt + TXT.navHint(lang));
  await sendWithTyping(chat, TXT.hint(lang));

  try {
    await sendTyping(chat);
    await chat.sendMessage(mainMenu(lang, name));
    if (VERBOSE_LOGS) console.log('[MENU] List enviado (bônus)');
  } catch {
    if (VERBOSE_LOGS) console.log('[MENU] List não suportado/ignorado');
  }
}

/* ------------ MAPA DE ENTRADAS ------------ */
const INPUT_MAP = {
  '1':'marmitas','a':'marmitas','marmitas':'marmitas','marmita':'marmitas',
  '2':'salgados','b':'salgados','salgados':'salgados','salgado':'salgados','pastel':'salgados','tequenos':'salgados','tequeños':'salgados',
  '3':'picoles','c':'picoles','picoles':'picoles','paletas':'picoles','paleta':'picoles',
  '4':'donuts','d':'donuts','donuts':'donuts','donas':'donuts','dona':'donuts',
  '5':'productos','e':'productos','productos':'productos','venezolanos':'productos','venezuelanos':'productos',
  '6':'endereco','f':'endereco','endereco':'endereco','endereço':'endereco','direccion':'endereco','dirección':'endereco',
  '7':'atendente','g':'atendente','atendente':'atendente','esperar':'atendente','aguardar':'atendente'
};
function mapFreeTextToCategory(text){
  const tt = norm(text);
  if (INPUT_MAP[tt]) return INPUT_MAP[tt];
  for (const k of Object.keys(INPUT_MAP)) if (tt.startsWith(k)) return INPUT_MAP[k];
  return null;
}

/* ------------ FLUXO ------------ */
client.on('message', async (msg) => {
  try{
    // Ignora grupos (@g.us) e mensagens nossas
    if (!msg.from.endsWith('@c.us')) return;
    if (msg.fromMe) return;

    const S = sess(msg.from);
    const now = Date.now();
    const chat = await msg.getChat();
    const contact = await msg.getContact();
    const push = contact.pushname || 'Cliente';
    const textRaw = msg.body || '';
    const text = norm(textRaw);

    if (VERBOSE_LOGS) console.log('[MSG]', msg.from, msg.type, msg.body);

    /* --- RESET AUTOMÁTICO APÓS 60 MIN SEM INTERAÇÃO --- */
    const lastActive = Math.max(S.greetedAt || 0, S.lastMenuAt || 0);
    if (lastActive && (now - lastActive) > INACTIVITY_LIMIT) {
      if (VERBOSE_LOGS) console.log(`[RESET] Sessão expirada para ${msg.from}`);
      store[msg.from] = {
        lang: 'pt',
        name: null,
        askedLang: false,
        askedName: false,
        greetedAt: 0,
        lastMenuAt: 0,
        handoffUntil: 0,
        lastInvalidHintAt: 0
      };
      saveStore();
      await sendWithTyping(chat, TXT.askLangPT + '\n\n' + TXT.askLangES);
      return;
    }
    /* -------------------------------------------------- */

    /* 1) Escolher idioma (1ª vez) */
    if (!S.askedLang) {
      S.askedLang = true; saveStore();
      await sendWithTyping(chat, TXT.askLangPT + '\n\n' + TXT.askLangES);
      return;
    }
    if (!S.askedName) {
      // ler lang se o cliente já respondeu com PT/ES
      if (/(^|\b)(pt|portugues|português)\b/.test(text)) S.lang = 'pt';
      if (/(^|\b)(es|espanol|español)\b/.test(text))    S.lang = 'es';
      // pergunta nome
      S.askedName = true; saveStore();
      await sendWithTyping(chat, TXT.askName(S.lang));
      return;
    }
    if (!S.name) {
      const possibleName = clean(textRaw) || clean(firstWord(textRaw)) || 'Cliente';
      S.name = firstWord(possibleName) || 'Cliente'; saveStore();
      await sendWithTyping(chat, TXT.hi(S.lang, S.name));
      await sendMenuWithFallback(chat, S.lang, S.name);
      S.greetedAt = now; S.lastMenuAt = now; saveStore();
      return;
    }

    /* 2) Atendente (silêncio até pedir menu) */
    if (S.handoffUntil && now < S.handoffUntil) {
      const sair = ['menu','menú','principal','0','voltar','volver','anterior','back'].some(k=>text.includes(k));
      if (sair) {
        S.handoffUntil = 0; saveStore();
        await sendWithTyping(chat, TXT.reopen(S.lang));
        await sendMenuWithFallback(chat, S.lang, S.name || push);
      }
      return;
    }

    /* 3) Navegação (menu/voltar) – antes de saudação */
    const goMain = ['menu','menú','principal','0'].some(k=>text.includes(k));
    const goBack = ['voltar','volver','anterior','back'].some(k=>text.includes(k));
    if (goMain || goBack) {
      if ((now - S.lastMenuAt) > MENU_COOLDOWN_MS) {
        S.lastMenuAt = now; saveStore();
        await sendMenuWithFallback(chat, S.lang, S.name || push);
      }
      return;
    }

    /* 4) Clique no List */
    if (msg.type==='list_response' && msg.selectedRowId) {
      await handleCategory(msg.selectedRowId, chat, S);
      return;
    }

    /* 5) Número/letra/nome da opção */
    const cat = mapFreeTextToCategory(text);
    if (cat) { await handleCategory(cat, chat, S); return; }

    /* 5.1) Se não é opção válida, ficar em silêncio (ou lembrar raramente) */
    if (!cat) {
      if (IGNORE_INVALID) {
        if (INVALID_HINT_COOLDOWN_MS > 0) {
          const nowMs = Date.now();
          if (nowMs - (S.lastInvalidHintAt || 0) > INVALID_HINT_COOLDOWN_MS) {
            S.lastInvalidHintAt = nowMs; saveStore();
            const hint = (S.lang==='es')
              ? "Cuando quieras seguir, escribe *1–7*, *A–G* o el *nombre* de la opción. (Escribe *menu* para el menú inicial)"
              : "Quando quiser continuar, digite *1–7*, *A–G* ou o *nome* da opção. (Digite *menu* para o menu inicial)";
            await sendWithTyping(chat, hint);
          }
        }
        return; // 🔇 silêncio total para inválidos (sem cooldown de lembrete)
      }
      // Se IGNORE_INVALID = false, poderia cair num fallback aqui.
    }

    /* 6) Intenções soltas (ainda válidas) */
    if (['entrega','delivery'].some(k=>text.includes(k))) { await sendWithTyping(chat, TXT.entrega(S.lang) + TXT.navHint(S.lang)); return; }
    if (['endereco','endereço','direccion','dirección','retirada','retiro','bairro','barrio','pedido','orden','pix','dinheiro','efectivo','cartao','cartão','tarjeta','pagamento','pago'].some(k=>text.includes(k))) {
      await sendWithTyping(chat, TXT.area(S.lang) + TXT.navHint(S.lang)); return;
    }

    /* 7) Saudação+menu após cooldown */
    if ((now - S.greetedAt) > GREET_COOLDOWN_MS) {
      await sendWithTyping(chat, TXT.hi(S.lang, S.name || push));
      await sendMenuWithFallback(chat, S.lang, S.name || push);
      S.greetedAt = now; S.lastMenuAt = now; saveStore();
    }
  }catch(e){ console.error('Erro no handler:', e); }
});

/* ------------ CATEGORIAS ------------ */
async function handleCategory(id, chat, S){
  const lang = S.lang;

  async function sendImagesFor(cat){
    const imgs = listImagesForCategory(cat);
    if (!imgs.length) return;
    for (const p of imgs) {
      try {
        const media = MessageMedia.fromFilePath(p);
        await sendTyping(chat);
        await chat.sendMessage(media); // sem caption
      } catch(e){
        console.error(`[MIDIA] Erro ao enviar ${p}:`, e);
      }
    }
  }
  async function afterCategory(){
    await sendWithTyping(chat, TXT.afterCat(lang) + TXT.navHint(lang));
  }

  switch(id){
    case 'marmitas': {
      await sendImagesFor('marmitas');
      await afterCategory(); break;
    }
    case 'donuts': {
      await sendImagesFor('donuts');
      await afterCategory(); break;
    }
    case 'salgados': {
      await sendImagesFor('salgados');
      const itens = (MENU.salgados||[]).map((x,i)=>`${i+1}. ${x}`).join('\n');
      if (itens) await sendWithTyping(chat, itens + TXT.navHint(lang));
      await afterCategory(); break;
    }
    case 'picoles': {
      await sendImagesFor('picoles');
      const zlt = [ 'Uva','Morango','Maracujá','Limão','Tamarindo','Abacaxi' ];
      const trad= [ 'Manga','Leite Condensado','Graviola','Flocos','Chocolate','Amendoim','Maracujá ao Leite','Abacaxi ao leite','Morango ao leite','Coco Branco','Romeu e Julieta' ];
      const textoPT = `*Zero Lactose Tradicional 55g*\n- ${zlt.join('\n- ')}\n\n*Tradicional 55g*\n- ${trad.join('\n- ')}\n\n*Açaí 250ml*`;
      const textoES = `*Zero Lactosa Tradicional 55g*\n- ${zlt.join('\n- ')}\n\n*Tradicional 55g*\n- ${trad.join('\n- ')}\n\n*Açaí 250ml*`;
      await sendWithTyping(chat, t(lang, textoPT, textoES) + TXT.navHint(lang));
      await afterCategory(); break;
    }
    case 'productos': {
      await sendImagesFor('productos');
      const itens = (MENU.productos||[]).map((x,i)=>`${i+1}. ${x}`).join('\n');
      if (itens) await sendWithTyping(chat, itens + TXT.navHint(lang));
      await afterCategory(); break;
    }
    case 'endereco': {
      await sendWithTyping(chat, TXT.area(lang) + TXT.navHint(lang)); break;
    }
    case 'atendente': {
      S.handoffUntil = Date.now() + HANDOFF_MINUTES*60*1000; saveStore();
      await sendWithTyping(chat, TXT.handoff(lang) + TXT.navHint(lang)); break;
    }
    default: {
      await sendMenuWithFallback(chat, lang, S.name || 'Cliente');
    }
  }
}
