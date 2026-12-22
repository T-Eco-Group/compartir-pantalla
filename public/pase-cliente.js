// Ayudas del cliente para la entrada: el pase de llamada, la sala del año y el nombre del hub. Script clásico (sin build) que también se puede
// require() desde Node para probarlo.
(function (raiz, fabrica) {
  const api = fabrica();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else raiz.PaseCliente = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const NOMBRE_MAX = 40; // el mismo tope que el servidor le pone a los nombres

  // Cookies que deja el servidor al volver de T-Eco Hub (hub.js): cómo se llama la persona y, por un
  // momento, que entre directo sin pasar por el formulario.
  const COOKIE_NOMBRE = 'teco_llamada_nombre';
  const COOKIE_ENTRAR = 'teco_llamada_entrar';

  // La sala de siempre: "teco2026", "teco2027"… El año es el de Santo Domingo, no el del servidor (UTC).
  // T-Eco Admin calcula la misma para las PCs de la clase (server/src/aula/sala.ts).
  function salaDelAno(ahora = new Date()) {
    return `teco${new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santo_Domingo', year: 'numeric' }).format(ahora)}`;
  }

  // `cookies` es document.cookie. Devuelve '' si no está o no se puede leer.
  function leerCookie(cookies, nombre) {
    for (const parte of cookies.split(';')) {
      const i = parte.indexOf('=');
      if (i < 0 || parte.slice(0, i).trim() !== nombre) continue;
      try { return decodeURIComponent(parte.slice(i + 1).trim()); } catch { return ''; }
    }
    return '';
  }

  // Lo que el servidor contesta cuando no deja entrar (mensaje { type: 'error', codigo }).
  const ERRORES = {
    'pase-requerido': 'Esta sala es de una clase de T-Eco. Entra desde la computadora del laboratorio.',
    'pase-invalido': 'Este enlace ya no sirve. Pídele al profesor que vuelva a abrir la clase.',
  };

  // `search` es location.search. El pase vacío cuenta como ausente.
  function leerParametros(search) {
    const p = new URLSearchParams(search);
    return { sala: p.get('sala') || '', pase: (p.get('pase') || '').trim() || null, hubFallo: p.get('hub') === 'error' };
  }

  const esTexto = (x) => typeof x === 'string' && x.trim() !== '';

  // Lee el cuerpo del pase SOLO para mostrar "Entras como …" mientras llega el welcome. No verifica
  // la firma ni la vigencia: quien decide si el pase sirve es el servidor, y el nombre definitivo
  // es el del welcome. Devuelve { nombre, sala } o null; nunca lanza.
  function decodificarPase(token) {
    try {
      if (typeof token !== 'string') return null;
      const partes = token.split('.');
      if (partes.length !== 3) return null;
      const base64 = partes[1].replace(/-/g, '+').replace(/_/g, '/');
      const bytes = Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
      const c = JSON.parse(new TextDecoder().decode(bytes));
      if (c === null || typeof c !== 'object' || !esTexto(c.nombre) || !esTexto(c.sala)) return null;
      return { nombre: c.nombre.slice(0, NOMBRE_MAX), sala: c.sala };
    } catch {
      return null;
    }
  }

  // Texto para el alert del lobby, o null si el código no es de los que conocemos.
  function textoDeError(codigo) {
    return Object.hasOwn(ERRORES, codigo) ? ERRORES[codigo] : null;
  }

  return { COOKIE_NOMBRE, COOKIE_ENTRAR, NOMBRE_MAX, salaDelAno, leerCookie, leerParametros, decodificarPase, textoDeError };
});
