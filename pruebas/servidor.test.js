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
      if (m) { clearTimeout(limite); clearInterval(vigia); resolver(m); }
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
