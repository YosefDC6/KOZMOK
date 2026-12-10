// =========================================================
// Lo que comparten las ventanas "Generar guía" (pedido) y "Enviar cambio"
// (devolución): la dirección que dio el cliente, las cajas y, si falta algún
// dato que pide la paquetería, solo ese campo.
//   info: { destino, faltan: [{ campo, texto }], cajas, estados }
// =========================================================
window.GuiaEnvio = (function () {
    const ETQ = { nombre: 'Quién recibe', telefono: 'Teléfono (10 dígitos)', calle: 'Calle', numero: 'Número exterior', colonia: 'Colonia',
        ciudad: 'Ciudad o municipio', estado: 'Estado', cp: 'Código postal' };
    const caja = (c) => `${c.peso} kg · ${c.largo} × ${c.ancho} × ${c.alto} cm${c.piezas ? ` · ${c.piezas} ${c.piezas === 1 ? 'pieza' : 'piezas'}` : ''}`;

    function resumen(info) {
        const t = info.destino || {};
        const est = (info.estados || []).find((e) => e.codigo === t.estado);
        const linea = [[t.calle, t.numero].filter(Boolean).join(' '), t.colonia, t.ciudad, est ? est.nombre : t.estado, t.cp].filter(Boolean).map(escHTML).join(', ');
        const cajas = info.cajas || [];
        const faltan = info.faltan || [];
        if (faltan.some((x) => x.campo === 'colonia') && /^\d{5}$/.test(t.cp || '')) setTimeout(() => sugerirColonias(t.cp), 0);
        return `
            <div style="font-size:.85rem;margin-bottom:10px"><span class="sim-lbl">Se envía a</span>
                <strong>${escHTML(t.nombre || '')}</strong>${t.telefono ? ` · ${escHTML(t.telefono)}` : ''}<br>${linea || 'Sin dirección'}
                ${t.referencias ? `<br><span style="color:var(--text-muted)">${escHTML(t.referencias)}</span>` : ''}</div>
            <div style="font-size:.85rem;margin-bottom:10px"><span class="sim-lbl">${cajas.length > 1 ? `${cajas.length} cajas` : 'Caja'}</span>${cajas.map(caja).join('<br>')}</div>
            ${faltan.length ? `<p style="font-size:.8rem;margin:0 0 6px;color:var(--warning)">${faltan.length === 1 ? 'El cliente no dio este dato' : 'El cliente no dio estos datos'} y la paquetería lo pide:</p>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px 10px;margin-bottom:6px">${faltan.map(({ campo }) => `<div><label class="sim-lbl">${ETQ[campo]}</label>
                ${campo === 'estado' ? `<select class="pd-input" data-falta="estado"><option value="">Elige…</option>${(info.estados || []).map((e) => `<option value="${e.codigo}">${escHTML(e.nombre)}</option>`).join('')}</select>`
                    : `<input class="pd-input" data-falta="${campo}" ${campo === 'colonia' ? 'list="ge-colonias"' : ''} maxlength="${campo === 'cp' ? 5 : campo === 'telefono' ? 15 : 100}" value="${escHTML(t[campo] || '')}" />`}</div>`).join('')}</div><datalist id="ge-colonias"></datalist>` : ''}`;
    }
    // Colonias de ese código postal, para elegirla en lugar de escribirla.
    async function sugerirColonias(cp) {
        try {
            const z = await api(`/admin/envios/cp/${cp}`);
            const dl = document.getElementById('ge-colonias');
            if (dl) dl.innerHTML = (z.colonias || []).map((c) => `<option value="${escHTML(c)}">`).join('');
        } catch { /* se escribe a mano */ }
    }
    // { destino } con lo capturado, o { error } si todavía falta algo.
    function leer(raiz, info) {
        const destino = {};
        for (const { campo, texto } of info.faltan || []) {
            const v = raiz.querySelector(`[data-falta="${campo}"]`).value.trim();
            if (!v) return { error: `Falta ${texto}` };
            destino[campo] = v;
        }
        return { destino };
    }
    return { resumen, leer, caja };
})();
