// Pruebas del servidor: arrancan el servidor de verdad en un puerto libre y hablan con él por WebSocket.
process.env.SIN_CANAL = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const servidor = require('../server');

let puerto;
const caidas = [];
const registrarCaida = (e) => caidas.push(e);
const salaNueva = (prefijo) => `${prefijo}-${Math.random().toString(36).slice(2, 10)}`;

test.beforeEach(() => { caidas.length = 0; });
test.before(async () => {
  process.on('uncaughtException', registrarCaida);
  puerto = await servidor.iniciar(0);
});
test.after(async () => {
  process.off('uncaughtException', registrarCaida);
  await servidor.detener();
});

// Conecta y guarda todo lo que llega, para poder esperar por tipo de mensaje.
function conectar() {
  return new Promise((resolver, rechazar) => {
    const ws = new WebSocket(`ws://127.0.0.1:${puerto}/ws`);
    ws.recibidos = [];
    ws.on('message', (d, bin) => { if (!bin) ws.recibidos.push(JSON.parse(d.toString())); });
    ws.once('open', () => resolver(ws));
    ws.once('error', rechazar);
  });
}
function esperar(ws, tipo, ms = 2000) {
  return new Promise((resolver, rechazar) => {
    const limite = setTimeout(() => {
      clearInterval(vigia);
      rechazar(new Error(`no llegó "${tipo}"; llegó ${JSON.stringify(ws.recibidos)}`));
    }, ms);
    const vigia = setInterval(() => {
      const m = ws.recibidos.find((x) => x.type === tipo);
      if (m) { clearTimeout(limite); clearInterval(vigia); resolver(m); return; }
      // Si el servidor ya lanzó una excepción no tiene sentido seguir esperando: se falla al instante.
      if (caidas.length) { clearTimeout(limite); clearInterval(vigia); rechazar(new Error(`el servidor lanzó: ${caidas[0].message}`)); }
    }, 5);
  });
}
const enviar = (ws, obj) => ws.send(JSON.stringify(obj));
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));

test('mensajes que no son objetos', async (t) => {
  for (const crudo of ['null', '42', '"x"', '[]', 'true']) {
    await t.test(`el servidor sigue vivo tras un frame ${crudo}`, async () => {
      const malo = await conectar();
      malo.send(crudo);
      await pausa(50);
      assert.deepEqual(caidas, [], 'el manejador lanzó una excepción');
      const bueno = await conectar();
      enviar(bueno, { type: 'join', room: salaNueva('viva'), name: 'Ana' });
      const bienvenida = await esperar(bueno, 'welcome');
      assert.equal(bienvenida.type, 'welcome');
      malo.close(); bueno.close();
    });
  }

  await t.test('un frame de texto de más de 16 MiB descarta esa conexión y el servidor sigue vivo', async () => {
    const malo = await conectar();
    const cerrada = new Promise((r) => malo.once('close', r));
    malo.on('error', () => {});
    malo.send('x'.repeat(17 * 1024 * 1024));
    await cerrada;
    await pausa(100); // el error de la conexión se emite un poco después del cierre
    assert.deepEqual(caidas, [], 'el error de la conexión tumbó el proceso');
    const bueno = await conectar();
    enviar(bueno, { type: 'join', room: salaNueva('grande'), name: 'Ana' });
    await esperar(bueno, 'welcome');
    bueno.close();
  });

  await t.test('un frame null estando ya dentro de la sala no afecta a los demás', async () => {
    const sala = salaNueva('dentro');
    const a = await conectar();
    enviar(a, { type: 'join', room: sala, name: 'A' });
    await esperar(a, 'welcome');
    a.send('null');
    await pausa(50);
    const b = await conectar();
    enviar(b, { type: 'join', room: sala, name: 'B' });
    const bienvenidaB = await esperar(b, 'welcome');
    assert.deepEqual(bienvenidaB.peers.map((p) => p.name), ['A']);
    assert.deepEqual(caidas, []);
    a.close(); b.close();
  });
});

test('iniciar rechaza con EADDRINUSE si el puerto está ocupado, en vez de tumbar el proceso', async () => {
  // El módulo es un servidor único y ya está escuchando en este proceso: se prueba en un proceso
  // aparte, que ocupa su puerto contra el servidor de las pruebas.
  const { execFile } = require('node:child_process');
  const programa = "require('./server').iniciar(Number(process.argv[1])).then(() => console.log('ESCUCHA'), (e) => console.log('RECHAZADO ' + e.code));";
  const salida = await new Promise((resolver) => {
    execFile(process.execPath, ['-e', programa, String(puerto)], { cwd: require('node:path').join(__dirname, '..'), env: { ...process.env, SIN_CANAL: '1' }, timeout: 10000 },
      (error, stdout, stderr) => resolver({ error, stdout: stdout.trim(), stderr }));
  });
  assert.equal(salida.stdout, 'RECHAZADO EADDRINUSE', salida.stderr.split('\n').slice(0, 4).join(' | '));
  assert.equal(salida.error, null);
});

test('versionarHtml pone ?v= a app.js, estilos.css y pase-cliente.js, y a nada más', () => {
  const html = '<link rel="stylesheet" href="/estilos.css">\n<script src="/pase-cliente.js"></script>\n<script src="/app.js"></script>\n<script src="/otro.js"></script>';
  assert.equal(
    servidor.versionarHtml(html, 'v9'),
    '<link rel="stylesheet" href="/estilos.css?v=v9">\n<script src="/pase-cliente.js?v=v9"></script>\n<script src="/app.js?v=v9"></script>\n<script src="/otro.js"></script>',
  );
});

test.describe('campos con tipo inesperado dentro de un objeto', () => {
  // JSON válido y objeto, pero con un campo que no es del tipo esperado: `{"toString":1}` hace que
  // String()/Number() lancen "Cannot convert object to primitive value".
  const raros = ['{"toString":1}', '{}', '[]', '1', 'true'];
  // Mensaje JSON crudo con `campo` puesto al valor (ya en JSON) sin pasarlo por JSON.stringify.
  const conCampo = (base, campo, valorJson) => JSON.stringify({ ...base, [campo]: '@@' }).replace('"@@"', valorJson);

  for (const valor of raros) {
    for (const [campo, base] of [['room', { type: 'join', name: 'a' }], ['name', { type: 'join', room: 'raros-nombre' }], ['pase', { type: 'join', room: 'raros-pase' }]]) {
      test(`join con ${campo} = ${valor} no tumba el servidor`, async () => {
        const malo = await conectar();
        malo.send(conCampo(base, campo, valor));
        await pausa(50);
        assert.deepEqual(caidas, [], 'el manejador lanzó una excepción');
        const bueno = await conectar();
        enviar(bueno, { type: 'join', room: salaNueva('tras-join'), name: 'Ana' });
        assert.equal((await esperar(bueno, 'welcome')).type, 'welcome');
        malo.close(); bueno.close();
      });
    }

    for (const [campo, base] of [['text', { type: 'chat' }], ['t', { type: 'ack' }]]) {
      test(`${base.type} con ${campo} = ${valor} no tumba el servidor y el chat sigue funcionando`, async () => {
        const sala = salaNueva('raros-sala');
        const a = await conectar();
        enviar(a, { type: 'join', room: sala, name: 'A' });
        await esperar(a, 'welcome');
        const b = await conectar();
        enviar(b, { type: 'join', room: sala, name: 'B' });
        await esperar(b, 'welcome');
        a.send(conCampo(base, campo, valor));
        await pausa(50);
        assert.deepEqual(caidas, [], 'el manejador lanzó una excepción');
        enviar(a, { type: 'chat', text: 'sigo aquí' });
        const chat = await esperar(b, 'chat');
        assert.equal(chat.text, 'sigo aquí');
        assert.equal(chat.name, 'A');
        a.close(); b.close();
      });
    }
  }

  test('un room que no es texto no abre sala: el join se ignora', async () => {
    const ws = await conectar();
    ws.send('{"type":"join","room":123,"name":"a"}');
    await pausa(50);
    assert.deepEqual(ws.recibidos, []);
    ws.close();
  });
});

// ---------------------------------------------------------------------------------------------
// Pase de llamada (JWT HS256 firmado con TECO_CALL_SECRETO). Los pases de prueba se firman aquí
// con node:crypto: el emisor real vive en teco-admin y no se importa.
// ---------------------------------------------------------------------------------------------
const crypto = require('node:crypto');
const pase = require('../pase');

const SECRETO = 'secreto-de-prueba-de-al-menos-32-caracteres';
const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
const segundos = () => Math.floor(Date.now() / 1000);
function firmar(claims, { secreto = SECRETO, header = { alg: 'HS256', typ: 'JWT' } } = {}) {
  const cuerpo = `${b64(header)}.${b64(claims)}`;
  return `${cuerpo}.${crypto.createHmac('sha256', secreto).update(cuerpo).digest('base64url')}`;
}
const claimsValidos = (extra = {}) => {
  const iat = segundos() - 10;
  return { nombre: 'María Pérez', sala: 'teco-clase-1', sub: 'u-123', iat, exp: iat + 4 * 3600, ...extra };
};

test.describe('pase de llamada en el servidor', () => {
  test.beforeEach(() => { process.env.TECO_CALL_SECRETO = SECRETO; });
  test.after(() => { delete process.env.TECO_CALL_SECRETO; });

  async function unirse(mensaje) {
    const ws = await conectar();
    enviar(ws, { type: 'join', ...mensaje });
    return ws;
  }
  async function respuesta(ws) {
    const t0 = Date.now();
    while (Date.now() - t0 < 2000) {
      const m = ws.recibidos.find((x) => x.type === 'welcome' || x.type === 'error');
      if (m) return m;
      await pausa(5);
    }
    throw new Error('el servidor no respondió al join');
  }

  test.describe('con pase válido', () => {
    test('entra con el nombre y la sala del pase aunque el cliente mande otros', async () => {
      const sala = salaNueva('teco-aula');
      const dentro = await unirse({ pase: firmar(claimsValidos({ sala, nombre: 'Profe Ana' })) });
      await respuesta(dentro);

      const alumno = await unirse({ room: 'sala-falsa', name: 'Nombre Falso', pase: firmar(claimsValidos({ sala, nombre: 'María Pérez' })) });
      const bienvenida = await respuesta(alumno);

      assert.equal(bienvenida.type, 'welcome');
      assert.deepEqual(bienvenida.peers.map((p) => p.name), ['Profe Ana']);
      assert.equal(bienvenida.name, 'María Pérez');
      assert.equal(bienvenida.room, sala);
      const aviso = await esperar(dentro, 'peer-joined');
      assert.equal(aviso.name, 'María Pérez');
      dentro.close(); alumno.close();
    });

    test('la sala del pase se normaliza a minúsculas y un nombre de 40 caracteres entra completo', async () => {
      const sala = salaNueva('teco-mayus');
      const ws = await unirse({ pase: firmar(claimsValidos({ sala: sala.toUpperCase(), nombre: 'N'.repeat(40) })) });
      const bienvenida = await respuesta(ws);
      assert.equal(bienvenida.room, sala);
      assert.equal(bienvenida.name, 'N'.repeat(40));
      ws.close();
    });

    test('un nombre de 60 caracteres en el pase entra recortado a los primeros 40', async () => {
      const largo = `${'A'.repeat(40)}${'B'.repeat(20)}`;
      const ws = await unirse({ pase: firmar(claimsValidos({ sala: salaNueva('teco-largo'), nombre: largo })) });
      const bienvenida = await respuesta(ws);
      assert.equal(bienvenida.type, 'welcome');
      assert.equal(bienvenida.name, 'A'.repeat(40));
      ws.close();
    });

    test('un pase de otra sala no abre la sala que pide el cliente', async () => {
      const mia = salaNueva('teco-mia');
      const ajena = salaNueva('teco-ajena');
      const victima = await unirse({ pase: firmar(claimsValidos({ sala: ajena, nombre: 'Víctima' })) });
      await respuesta(victima);
      const intruso = await unirse({ room: ajena, name: 'Intruso', pase: firmar(claimsValidos({ sala: mia })) });
      const bienvenida = await respuesta(intruso);
      assert.equal(bienvenida.room, mia);
      assert.deepEqual(bienvenida.peers, []);
      victima.close(); intruso.close();
    });
  });

  test.describe('salas teco-*', () => {
    test('sin pase responde pase-requerido y no entra a la sala', async () => {
      const sala = salaNueva('teco-cerrada');
      const dentro = await unirse({ pase: firmar(claimsValidos({ sala })) });
      await respuesta(dentro);
      const ws = await unirse({ room: sala, name: 'Colado' });
      assert.deepEqual(await respuesta(ws), { type: 'error', codigo: 'pase-requerido' });
      await pausa(50);
      assert.equal(dentro.recibidos.some((m) => m.type === 'peer-joined'), false);
      assert.equal(ws.recibidos.some((m) => m.type === 'welcome'), false);
      dentro.close(); ws.close();
    });

    test('el prefijo se detecta sin importar mayúsculas', async () => {
      const ws = await unirse({ room: salaNueva('TECO-Clase'), name: 'Colado' });
      assert.deepEqual(await respuesta(ws), { type: 'error', codigo: 'pase-requerido' });
      ws.close();
    });

    test('una sala llamada "teco" sin guion no es de clase y sigue abierta', async () => {
      const ws = await unirse({ room: 'teco', name: 'Ana' });
      assert.equal((await respuesta(ws)).type, 'welcome');
      ws.close();
    });

    const casos = [
      ['vencido', () => firmar(claimsValidos({ iat: segundos() - 7200, exp: segundos() - 3600 }))],
      ['manipulado (nombre cambiado con la firma original)', () => {
        const [h, , f] = firmar(claimsValidos({ nombre: 'Original' })).split('.');
        return `${h}.${b64(claimsValidos({ nombre: 'Falso' }))}.${f}`;
      }],
      ['firmado con otro secreto', () => firmar(claimsValidos(), { secreto: 'otro-secreto-distinto-de-32-caracteres!!' })],
      ['con alg none', () => `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claimsValidos())}.`],
      ['sin la reclamación nombre', () => firmar(claimsValidos({ nombre: undefined }))],
      ['que no es un JWT', () => 'esto-no-es-un-pase'],
    ];
    for (const [nombre, hacer] of casos) {
      test(`un pase ${nombre} responde pase-invalido y no entra`, async () => {
        const sala = salaNueva('teco-invalida');
        const ws = await unirse({ room: sala, name: 'Colado', pase: hacer() });
        assert.deepEqual(await respuesta(ws), { type: 'error', codigo: 'pase-invalido' });
        await pausa(50);
        assert.equal(ws.recibidos.some((m) => m.type === 'welcome'), false);
        const otro = await unirse({ pase: firmar(claimsValidos({ sala })) });
        assert.deepEqual((await respuesta(otro)).peers, []);
        ws.close(); otro.close();
      });
    }

    test('sin TECO_CALL_SECRETO configurado se rechaza hasta un pase bien formado', async () => {
      delete process.env.TECO_CALL_SECRETO;
      const sala = salaNueva('teco-sin-secreto');
      const ws = await unirse({ room: sala, name: 'Colado', pase: firmar(claimsValidos({ sala })) });
      assert.deepEqual(await respuesta(ws), { type: 'error', codigo: 'pase-invalido' });
      const sinPase = await unirse({ room: sala, name: 'Colado' });
      assert.deepEqual(await respuesta(sinPase), { type: 'error', codigo: 'pase-requerido' });
      ws.close(); sinPase.close();
    });

    test('tras un rechazo la misma conexión puede reintentar con un pase bueno', async () => {
      const sala = salaNueva('teco-reintento');
      const ws = await unirse({ room: sala, name: 'Ana' });
      await respuesta(ws);
      enviar(ws, { type: 'join', pase: firmar(claimsValidos({ sala, nombre: 'Ana Real' })) });
      const bienvenida = await esperar(ws, 'welcome');
      assert.equal(bienvenida.name, 'Ana Real');
      ws.close();
    });
  });

  test.describe('salas normales', () => {
    test('sin pase entran con el nombre y la sala del cliente, igual que antes', async () => {
      const sala = salaNueva('libre');
      const a = await unirse({ room: sala, name: 'Ana' });
      await respuesta(a);
      const b = await unirse({ room: sala, name: 'Beto' });
      const bienvenida = await respuesta(b);
      assert.deepEqual(bienvenida.peers.map((p) => p.name), ['Ana']);
      assert.equal(bienvenida.name, 'Beto');
      assert.equal(bienvenida.room, sala);
      a.close(); b.close();
    });

    test('sin nombre entran como Invitado, igual que antes', async () => {
      const ws = await unirse({ room: salaNueva('libre') });
      assert.equal((await respuesta(ws)).name, 'Invitado');
      ws.close();
    });

    test('con un pase inválido responden pase-invalido en vez de entrar con otra identidad', async () => {
      const ws = await unirse({ room: salaNueva('libre'), name: 'Ana', pase: 'pase-roto' });
      assert.deepEqual(await respuesta(ws), { type: 'error', codigo: 'pase-invalido' });
      ws.close();
    });
  });
});

// ---------------------------------------------------------------------------------------------
// pase.js por sí solo: verificación exacta, con la hora inyectada.
// ---------------------------------------------------------------------------------------------
test.describe('pase.verificar', () => {
  const AHORA = 1_800_000_000;
  const base = { nombre: 'Ana', sala: 'teco-x', sub: 'u-1', iat: AHORA - 60, exp: AHORA - 60 + 4 * 3600 };
  const ver = (token, secreto = SECRETO) => pase.verificar(token, { secreto, ahora: AHORA });

  test('acepta un pase correcto y devuelve exactamente sus reclamaciones', () => {
    assert.deepEqual(ver(firmar(base)), { ok: true, pase: base });
  });

  for (const campo of ['nombre', 'sala', 'sub']) {
    test(`rechaza si falta ${campo}`, () => {
      assert.deepEqual(ver(firmar({ ...base, [campo]: undefined })), { ok: false, motivo: 'reclamaciones' });
    });
    test(`rechaza si ${campo} está vacío`, () => {
      assert.deepEqual(ver(firmar({ ...base, [campo]: '  ' })), { ok: false, motivo: 'reclamaciones' });
    });
    test(`rechaza si ${campo} no es texto`, () => {
      assert.deepEqual(ver(firmar({ ...base, [campo]: 7 })), { ok: false, motivo: 'reclamaciones' });
    });
  }

  test('recorta un nombre de más de 40 caracteres y deja intacto uno de 40', () => {
    assert.deepEqual(ver(firmar({ ...base, nombre: `${'N'.repeat(40)}resto` })), { ok: true, pase: { ...base, nombre: 'N'.repeat(40) } });
    assert.deepEqual(ver(firmar({ ...base, nombre: 'M'.repeat(40) })), { ok: true, pase: { ...base, nombre: 'M'.repeat(40) } });
  });

  test('rechaza un pase que vence justo ahora y acepta uno que vence un segundo después', () => {
    assert.deepEqual(ver(firmar({ ...base, exp: AHORA })), { ok: false, motivo: 'vencido' });
    assert.equal(ver(firmar({ ...base, exp: AHORA + 1 })).ok, true);
  });

  test('rechaza si exp o iat no son números', () => {
    assert.deepEqual(ver(firmar({ ...base, exp: String(AHORA + 100) })), { ok: false, motivo: 'reclamaciones' });
    assert.deepEqual(ver(firmar({ ...base, iat: null })), { ok: false, motivo: 'reclamaciones' });
  });

  test('tolera 60 s de reloj adelantado en iat, pero no 61', () => {
    assert.equal(ver(firmar({ ...base, iat: AHORA + 60, exp: AHORA + 3600 })).ok, true);
    assert.deepEqual(ver(firmar({ ...base, iat: AHORA + 61, exp: AHORA + 3600 })), { ok: false, motivo: 'iat' });
  });

  test('rechaza una vigencia mayor de 24 h y una exp que no es posterior a iat', () => {
    assert.deepEqual(ver(firmar({ ...base, iat: AHORA - 10, exp: AHORA - 10 + 24 * 3600 + 1 })), { ok: false, motivo: 'vigencia' });
    assert.equal(ver(firmar({ ...base, iat: AHORA - 10, exp: AHORA - 10 + 24 * 3600 })).ok, true);
    assert.deepEqual(ver(firmar({ ...base, iat: AHORA + 30, exp: AHORA + 30 })), { ok: false, motivo: 'vigencia' });
    assert.deepEqual(ver(firmar({ ...base, iat: AHORA + 30, exp: AHORA + 10 })), { ok: false, motivo: 'vigencia' });
  });

  for (const alg of ['none', 'HS512', 'hs256', 'RS256']) {
    test(`rechaza alg ${alg} aunque la firma coincida`, () => {
      assert.deepEqual(ver(firmar(base, { header: { alg, typ: 'JWT' } })), { ok: false, motivo: 'alg' });
    });
  }

  test('rechaza firma con otro secreto, con la firma truncada y con la firma vacía', () => {
    const bueno = firmar(base);
    assert.deepEqual(ver(firmar(base, { secreto: 'x'.repeat(40) })), { ok: false, motivo: 'firma' });
    assert.deepEqual(ver(bueno.slice(0, -4)), { ok: false, motivo: 'firma' });
    assert.deepEqual(ver(`${bueno.split('.').slice(0, 2).join('.')}.`), { ok: false, motivo: 'formato' });
  });

  test('rechaza un cuerpo cambiado conservando la firma', () => {
    const [h, , f] = firmar(base).split('.');
    assert.deepEqual(ver(`${h}.${b64({ ...base, nombre: 'Otro' })}.${f}`), { ok: false, motivo: 'firma' });
  });

  test('rechaza tokens mal formados sin lanzar', () => {
    for (const malo of ['', 'a', 'a.b', 'a.b.c.d', '..', 'e30.e30.', '@@@.@@@.@@@', null, undefined, 42, {}]) {
      assert.equal(ver(malo).ok, false, `aceptó ${JSON.stringify(malo)}`);
    }
  });

  test('rechaza un cuerpo firmado que no es un objeto JSON', () => {
    for (const cuerpo of ['null', '[]', '"x"', '7']) {
      const firmado = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(cuerpo)}`;
      const token = `${firmado}.${crypto.createHmac('sha256', SECRETO).update(firmado).digest('base64url')}`;
      assert.deepEqual(ver(token), { ok: false, motivo: 'reclamaciones' }, cuerpo);
    }
  });

  test('sin secreto, o con uno de menos de 32 caracteres, nunca verifica', () => {
    const corto = 'corto-pero-firmado';
    assert.deepEqual(pase.verificar(firmar(base, { secreto: corto }), { secreto: corto, ahora: AHORA }), { ok: false, motivo: 'sin-secreto' });
    for (const s of [undefined, '', null]) {
      assert.deepEqual(pase.verificar(firmar(base), { secreto: s, ahora: AHORA }), { ok: false, motivo: 'sin-secreto' });
    }
  });

  test('compara la firma con crypto.timingSafeEqual y no lanza con firmas de otro largo', (t) => {
    const espia = t.mock.method(crypto, 'timingSafeEqual');
    assert.equal(ver(firmar(base)).ok, true);
    assert.equal(espia.mock.callCount(), 1);
    const [a, b] = espia.mock.calls[0].arguments;
    assert.equal(a.length, 32);
    assert.equal(b.length, 32);
    assert.deepEqual(ver(firmar(base).slice(0, -2)), { ok: false, motivo: 'firma' });
  });
});
