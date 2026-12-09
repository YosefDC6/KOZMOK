// =========================================================
// Paqueterías con las que se envían los pedidos y la página donde el
// cliente rastrea su guía. Lo usan el servidor (require: correos y
// avisos) y las páginas (<script>: Mis pedidos, gracias y el panel),
// así la lista y los enlaces son los mismos en todos lados.
//   - url:     página de rastreo con la guía ya puesta ({guia}).
//   - pagina:  página de rastreo de la paquetería cuando no acepta la
//              guía en la dirección: el cliente la copia y la pega ahí.
// =========================================================
(function (raiz) {
    const LISTA = [
        { id: 'dhl', nombre: 'DHL Express', url: 'https://www.dhl.com/mx-es/home/rastreo.html?tracking-id={guia}&submit=1' },
        { id: 'fedex', nombre: 'FedEx', url: 'https://www.fedex.com/fedextrack/?trknbr={guia}' },
        { id: 'ups', nombre: 'UPS', url: 'https://www.ups.com/track?loc=es_MX&tracknum={guia}' },
        { id: 'estafeta', nombre: 'Estafeta', pagina: 'https://www.estafeta.com/Herramientas/Rastreo' },
        { id: 'paquetexpress', nombre: 'Paquetexpress', pagina: 'https://www.paquetexpress.com.mx/' },
        { id: 'redpack', nombre: 'Redpack', pagina: 'https://www.redpack.com.mx/' },
        { id: '99minutos', nombre: '99 Minutos', pagina: 'https://www.99minutos.com/' },
        { id: 'correos', nombre: 'Correos de México', pagina: 'https://www.correosdemexico.gob.mx/SSLServicios/SeguimientoEnvio/Seguimiento.aspx' },
        { id: 'otra', nombre: 'Otra paquetería' },
    ];
    const sinAcentos = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

    // Encuentra la paquetería por su id o por cómo se escribió el nombre
    // ("DHL", "fedex", "Estafeta Mexicana"...). Pedidos viejos guardaban
    // texto libre en transportista; también se reconocen.
    function buscar(texto) {
        const t = sinAcentos(texto).replace(/[^a-z0-9]/g, '');
        if (!t) return null;
        return LISTA.find((p) => p.id === t)
            || LISTA.find((p) => p.id !== 'otra' && (t.includes(p.id) || t.includes(sinAcentos(p.nombre).replace(/[^a-z0-9]/g, ''))))
            || null;
    }

    // Datos para mostrar el rastreo de una guía:
    // { paqueteria, nombre, guia, url, directo }  (directo = la guía ya va en el enlace)
    // urlPropia: página de rastreo que dio la paquetería al generar la guía
    // (pedidos.rastreo_url); si viene, se usa en lugar de la de la lista.
    function rastreo(transportista, guia, urlPropia) {
        const g = String(guia || '').trim();
        if (!g) return null;
        const p = buscar(transportista);
        const nombre = p && p.id !== 'otra' ? p.nombre : (String(transportista || '').trim() || 'la paquetería');
        // https de la paquetería o "/pedidos.html?..." (recorrido dentro de la tienda)
        if (/^(https:\/\/|\/[a-z])/.test(urlPropia || '')) return { paqueteria: p ? p.id : 'otra', nombre, guia: g, url: urlPropia, directo: true, propio: urlPropia.startsWith('/') };
        if (p && p.url) return { paqueteria: p.id, nombre, guia: g, url: p.url.replace('{guia}', encodeURIComponent(g)), directo: true };
        return { paqueteria: p ? p.id : 'otra', nombre, guia: g, url: (p && p.pagina) || null, directo: false };
    }

    const api = { LISTA, buscar, rastreo };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else raiz.Paqueterias = api;
})(typeof window !== 'undefined' ? window : this);
