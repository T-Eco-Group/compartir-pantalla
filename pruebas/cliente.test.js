// Pruebas del cliente (public/): las ayudas puras del pase y el cableado de app.js con un DOM de mentira.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const PaseCliente = require('../public/pase-cliente.js');

const SECRETO = 's'.repeat(40);
const b64 = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x), 'utf8').toString('base64url');
// Un pase como el que emite el panel (la firma aquí es de verdad, aunque el cliente no la mira).
function hacerPase(reclamaciones, secreto = SECRETO) {
  const cuerpo = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(reclamaciones)}`;
  return `${cuerpo}.${crypto.createHmac('sha256', secreto).update(cuerpo).digest('base64url')}`;
}
const reclamaciones = (extra = {}) => ({ nombre: 'Ana Pérez', sala: 'teco-python', sub: 'u-1', iat: 1_700_000_000, exp: 1_700_014_400, ...extra });

test('parámetros de la URL', async (t) => {
  await t.test('lee sala y pase', () => {
    assert.deepEqual(PaseCliente.leerParametros('?sala=teco-python&pase=aaa.bbb.ccc'), { sala: 'teco-python', pase: 'aaa.bbb.ccc' });
  });
  await t.test('sin parámetros: sala vacía y sin pase', () => {
    assert.deepEqual(PaseCliente.leerParametros(''), { sala: '', pase: null });
  });
  await t.test('un pase vacío o de espacios cuenta como sin pase', () => {
    assert.equal(PaseCliente.leerParametros('?sala=x&pase=').pase, null);
    assert.equal(PaseCliente.leerParametros('?sala=x&pase=%20%20').pase, null);
  });
  await t.test('decodifica la sala escrita con porcentajes', () => {
    assert.equal(PaseCliente.leerParametros('?sala=mi%2Dsala').sala, 'mi-sala');
  });
});

test('pase solo para mostrar', async (t) => {
  await t.test('saca nombre y sala del cuerpo del pase', () => {
    assert.deepEqual(PaseCliente.decodificarPase(hacerPase(reclamaciones())), { nombre: 'Ana Pérez', sala: 'teco-python' });
  });
  await t.test('respeta acentos, eñes y emojis (UTF-8, no Latin-1)', () => {
    const r = PaseCliente.decodificarPase(hacerPase(reclamaciones({ nombre: 'José Ñandú 👋' })));
    assert.equal(r.nombre, 'José Ñandú 👋');
  });
  await t.test('recorta el nombre a 40 como hace el servidor', () => {
    const largo = 'A'.repeat(45);
    assert.equal(PaseCliente.decodificarPase(hacerPase(reclamaciones({ nombre: largo }))).nombre, 'A'.repeat(40));
  });
  await t.test('no mira la firma: es solo para mostrar, el servidor es quien verifica', () => {
    const falso = hacerPase(reclamaciones(), 'otro-secreto-'.repeat(4));
    assert.equal(PaseCliente.decodificarPase(falso).nombre, 'Ana Pérez');
  });
  for (const [caso, basura] of [
    ['no es un string', 42],
    ['es null', null],
    ['no tiene tres partes', 'abc'],
    ['el cuerpo no es base64', 'a.@@@.c'],
    ['el cuerpo no es JSON', `a.${b64('esto no es json')}.c`],
    ['el cuerpo es un arreglo', `a.${b64('[1,2]')}.c`],
    ['el nombre no es texto', hacerPase(reclamaciones({ nombre: 7 }))],
    ['el nombre está vacío', hacerPase(reclamaciones({ nombre: '   ' }))],
    ['falta la sala', hacerPase(reclamaciones({ sala: undefined }))],
  ]) {
    await t.test(`devuelve null sin lanzar si ${caso}`, () => {
      assert.equal(PaseCliente.decodificarPase(basura), null);
    });
  }
});

test('texto de los errores de entrada', async (t) => {
  await t.test('pase-requerido', () => {
    assert.equal(PaseCliente.textoDeError('pase-requerido'), 'Esta sala es de una clase de T-Eco. Entra desde la computadora del laboratorio.');
  });
  await t.test('pase-invalido', () => {
    assert.equal(PaseCliente.textoDeError('pase-invalido'), 'Este enlace ya no sirve. Pídele al profesor que vuelva a abrir la clase.');
  });
  await t.test('un código que no conoce no inventa texto', () => {
    assert.equal(PaseCliente.textoDeError('otra-cosa'), null);
    assert.equal(PaseCliente.textoDeError(undefined), null);
  });
});
