// public/admin/js/gestion-pedido.js
// Gestor de un pedido de cliente que se abre DENTRO del panel donde
// estés (CRM › Pedidos, ERP › Órdenes de clientes, ERP › Dashboard o
// SCM › Pedidos), para no tener que saltar de módulo:
//   - estado del envío (pipeline) y cancelación,
//   - registro del pago,
//   - datos e historial del cliente (CRM),
//   - partidas con su stock actual y los movimientos de inventario (SCM),
//   - procesos internos de la orden (bitácora del ERP),
//   - guía de envío: capturada a mano o generada con la paquetería (Envia.com).
// Uso:  GestionPedido.abrir(id, { onCambio: () => recargarListado() })

(function () {
    const FLUJO = ['pendiente', 'confirmado', 'procesando', 'enviado', 'entregado'];
    const ETIQUETA = ['Pendiente', 'Confirmado', 'Procesando', 'Enviado', 'Entregado'];
    const CANCELABLES = ['pendiente', 'confirmado', 'procesando'];
    let onCambio = null;
    let actual = null;

    const ic = (n, s) => (window.icon ? window.icon(n, s) : '');
    const fila = (k, v, estilo = '') => `<div style="display:flex;justify-content:space-between;gap:10px;${estilo}"><span>${k}</span><span class="mono">${v}</span></div>`;
    const pillOrigen = (o) => (o === 'erp' ? '<span class="origen-pill o-erp">ERP</span>' : '<span class="origen-pill">En línea</span>');

    function puedeGestionar() {
        const rol = (Sesion.usuario() || {}).rol;
        return ['pedidos', 'ordenes-erp', 'ordenes-compra'].some((k) => window.puedeVer && puedeVer(rol, k));
    }

    function overlay() {
        let el = document.getElementById('modal-gestion-pedido');
        if (!el) {
            el = document.createElement('div');
            el.className = 'modal-overlay';
            el.id = 'modal-gestion-pedido';
            el.innerHTML = '<div class="modal" style="max-width:680px" id="mgp-body"></div>';
            el.addEventListener('click', (e) => { if (e.target === el) cerrar(); });
            document.body.appendChild(el);
        }
        return el;
    }

    function cerrar() { overlay().classList.remove('open'); }

    // Lista de paqueterías y enlaces de rastreo (la misma que usa la tienda).
    function cargarPaqueterias() {
        if (window.Paqueterias) return Promise.resolve();
        return new Promise((ok) => {
            const s = document.createElement('script');
            s.src = '/js/paqueterias.js';
            s.onload = ok; s.onerror = ok;
            document.head.appendChild(s);
        });
    }
    const esc = (t) => (window.escHTML ? escHTML(t) : String(t == null ? '' : t));

    // Ventana para capturar la guía: paquetería (lista) + número.
    // Devuelve { paqueteria, transportista, numero_guia } o null si se cancela.
    async function pedirGuia({ titulo, okText = 'Guardar guía', requerida = true, d = {} }) {
        await cargarPaqueterias();
        const conEnvia = puedeGenerar(d);
        const lista = (window.Paqueterias && Paqueterias.LISTA) || [{ id: 'otra', nombre: 'Otra paquetería' }];
        const deCliente = window.Paqueterias && d.envio_carrier ? Paqueterias.buscar(d.envio_carrier) : null;   // la que eligió al comprar
        const actual = window.Paqueterias ? Paqueterias.buscar(d.transportista) || deCliente : null;
        const sel = actual ? actual.id : '';
        const fija = deCliente && sel === deCliente.id && (Sesion.usuario() || {}).rol !== 'admin';
        return new Promise((resolve) => {
            const ov = document.createElement('div');
            ov.className = 'confirm-overlay';
            ov.innerHTML = `
                <div class="confirm-box" style="max-width:420px;text-align:left">
                    <p style="margin-bottom:12px">${titulo}</p>
                    ${conEnvia ? `<button class="btn btn-primary btn-sm" data-gen style="width:100%;margin-bottom:6px">${ic('truck', 14)} Generar la guía con la paquetería</button>
                        <p style="font-size:.76rem;color:var(--text-muted);margin:0 0 12px;text-align:center">${d.envio_carrier ? 'Con el servicio y la dirección que eligió el cliente.' : 'Cotiza, elige servicio e imprime la etiqueta.'} O captúrala a mano:</p>` : ''}
                    <label class="sim-lbl">Paquetería</label>
                    <select class="pd-input" data-paq style="margin-bottom:${deCliente ? 4 : 10}px" ${fija ? 'disabled' : ''}>
                        <option value="">Elige la paquetería…</option>
                        ${lista.map((p) => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>${p.nombre}</option>`).join('')}
                    </select>
                    ${deCliente ? `<p style="font-size:.76rem;color:var(--text-muted);margin:0 0 10px">Es la que eligió el cliente${fija ? '; solo un administrador puede registrar otra' : ''}.</p>` : ''}
                    <input class="pd-input" data-otra placeholder="Nombre de la paquetería" style="margin-bottom:10px;display:${sel === 'otra' ? 'block' : 'none'}" value="${sel === 'otra' ? esc(d.transportista || '') : ''}" maxlength="100" />
                    <label class="sim-lbl">Número de guía</label>
                    <input class="pd-input mono" data-guia placeholder="Ej. 8821340012" maxlength="50" value="${esc(d.numero_guia || '')}" />
                    <div data-err style="color:var(--danger);font-size:.8rem;min-height:1.2em;margin:6px 0 10px"></div>
                    <p style="font-size:.78rem;color:var(--text-muted);margin:0 0 14px">El cliente recibe la guía en su cuenta y por correo, con el enlace para rastrear su paquete.</p>
                    <div class="confirm-actions">
                        <button class="btn btn-outline btn-sm" data-x>Cancelar</button>
                        <button class="btn btn-primary btn-sm" data-ok>${okText}</button>
                    </div>
                </div>`;
            document.body.appendChild(ov);
            requestAnimationFrame(() => ov.classList.add('open'));
            const $ = (k) => ov.querySelector(`[data-${k}]`);
            $('paq').addEventListener('change', () => { $('otra').style.display = $('paq').value === 'otra' ? 'block' : 'none'; });
            setTimeout(() => (sel ? $('guia') : $('paq')).focus(), 50);
            const cerrarV = (val) => { ov.classList.remove('open'); setTimeout(() => ov.remove(), 200); resolve(val); };
            const ok = () => {
                const paq = $('paq').value;
                const guia = $('guia').value.replace(/[^A-Za-z0-9-]/g, '');
                const otra = $('otra').value.trim();
                const err = (m) => { $('err').textContent = m; };
                if (!requerida && !paq && !guia) return cerrarV({ paqueteria: '', transportista: '', numero_guia: '' });
                if (!paq) return err('Elige la paquetería');
                if (paq === 'otra' && otra.length < 2) return err('Escribe el nombre de la paquetería');
                if (guia.length < 6) return err('Escribe el número de guía completo (mínimo 6 caracteres)');
                cerrarV({ paqueteria: paq, transportista: paq === 'otra' ? otra : '', numero_guia: guia });
            };
            $('ok').addEventListener('click', ok);
            $('guia').addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
            $('x').addEventListener('click', () => cerrarV(null));
            ov.addEventListener('click', (e) => { if (e.target === ov) cerrarV(null); });
            if (conEnvia) $('gen').addEventListener('click', async () => {
                ov.style.display = 'none';
                const hecho = await generarGuia(d);
                if (hecho) return cerrarV({ generada: true });
                ov.style.display = '';
            });
        });
    }

    // Guía de envío en el gestor: paquetería, número, enlace de rastreo y
    // botón para agregarla o corregirla mientras el pedido no se entrega.
    // Si la generó la paquetería: servicio, costo, etiqueta y recorrido.
    function bloqueGuia(d, editable) {
        if (d.estado === 'cancelado') return bloquePorCancelar(d, editable);
        const puedeEditar = editable && ['procesando', 'enviado'].includes(d.estado);
        const gen = editable && puedeGenerar(d);
        const env = d.envia && d.envia.envio;
        if (!d.numero_guia) {
            if (!puedeEditar && !gen) return '';
            return `<div class="pago-box" style="margin-top:0">
                <h4>${ic('truck', 15)} Guía de envío</h4>
                <div class="pb-sub">${d.estado === 'enviado' ? 'Este pedido salió sin guía: agrégala para que el cliente pueda rastrearlo.' : 'Puedes tenerla lista desde ahora; el cliente la recibe al marcar el pedido como enviado.'}
                    ${d.envio_servicio_nombre ? `<span style="display:block;margin-top:4px">El cliente eligió <strong>${esc(d.envio_servicio_nombre)}</strong>${d.envio_entrega ? ` (${esc(d.envio_entrega)})` : ''}${d.envio_sucursal ? ' · recoge en sucursal' : ''}.</span>` : ''}</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                    ${gen ? `<button class="btn btn-primary btn-sm" onclick="GestionPedido.generar()">${ic('truck', 14)} Generar con la paquetería</button>` : ''}
                    ${puedeEditar ? `<button class="btn btn-outline btn-sm" onclick="GestionPedido.guia()">${ic('plus', 14)} Capturar a mano</button>` : ''}
                </div>
            </div>`;
        }
        const ras = window.Paqueterias ? Paqueterias.rastreo(d.transportista, d.numero_guia, d.rastreo_url) : null;
        const cancelable = editable && env && ['confirmado', 'procesando'].includes(d.estado);
        return `<div class="pago-box pagado" style="margin-top:0">
            <h4>${ic('truck', 15)} Guía de envío</h4>
            <div class="pb-sub" style="margin:0">${esc(d.transportista || 'Paquetería')}${env && env.servicio ? ` · ${esc(env.servicio)}` : ''} · <span class="mono">${esc(d.numero_guia)}</span>
                ${ras && ras.url && !ras.propio ? ` · <a href="${esc(ras.url)}" target="_blank" rel="noopener">${ras.directo ? 'Rastrear' : 'Página de rastreo'}</a>` : ''}
                ${env && env.costo != null ? `<span style="display:block;font-size:.76rem;margin-top:2px">Generada el ${formatoFecha(env.fecha)} · costo de la guía ${formatoMoneda(env.costo)}</span>` : ''}</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">
                ${env && env.etiqueta_url ? `<a class="btn btn-outline btn-sm" href="${esc(env.etiqueta_url)}" target="_blank" rel="noopener">${ic('download', 14)} Etiqueta (PDF)</a>` : ''}
                ${env ? `<button class="btn btn-ghost btn-sm" onclick="GestionPedido.recorrido()">${ic('pin', 14)} Recorrido del paquete</button>` : ''}
                ${puedeEditar && !env ? `<button class="btn btn-ghost btn-sm" style="padding-left:0" onclick="GestionPedido.guia()">${ic('clipboard', 14)} Corregir guía</button>` : ''}
                ${cancelable ? `<button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="GestionPedido.cancelarGuia()">Cancelar guía</button>` : ''}
            </div>
            <div id="mgp-recorrido"></div>
        </div>`;
    }

    // Guía que la paquetería no canceló: se reintenta sola; aquí se fuerza o,
    // si ya se canceló directo en Envia.com, la cierra un administrador.
    function bloquePorCancelar(d, editable) {
        const g = d.envia && d.envia.por_cancelar;
        if (!g) return '';
        return `<div class="pago-box" style="margin-top:0;border-color:var(--danger)">
            <h4>${ic('alert', 15)} Guía sin cancelar</h4>
            <div class="pb-sub">${esc(g.paqueteria)} no canceló la guía <span class="mono">${esc(g.guia)}</span> y se podría cobrar. ${g.intentos < 48 ? 'Se vuelve a intentar sola cada 30 minutos.' : 'Ya se intentó muchas veces: cancélala en Envia.com.'}
                ${g.error ? `<span style="display:block;margin-top:4px;font-size:.76rem">Motivo: ${esc(g.error)}</span>` : ''}</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn btn-primary btn-sm" onclick="GestionPedido.cancelarPendiente()">Reintentar ahora</button>
                ${(Sesion.usuario() || {}).rol === 'admin' ? `<button class="btn btn-outline btn-sm" onclick="GestionPedido.cancelarPendiente(true)">Ya la cancelé en Envia.com</button>` : ''}
            </div>
        </div>`;
    }
    async function cancelarPendiente(ya = false) {
        if (ya && !(await confirmar('¿Confirmas que la guía ya aparece cancelada en Envia.com? Kozmok dejará de intentarlo.', { okText: 'Sí, ya está cancelada' }))) return;
        try {
            const r = await api(`/admin/pedidos/${actual.id}/envia/cancelar`, { method: 'POST', body: { pendiente: true, ya_cancelada: ya || undefined } });
            refrescar(r.message);
        } catch (e) { toast(e.message, 'error'); abrir(actual.id); }
    }

    // ¿Se puede generar la guía con la paquetería? (servidor configurado,
    // pedido pagado con dirección y sin guía generada).
    function puedeGenerar(d) {
        const e = d && d.envia;
        return !!(e && e.activo && !e.envio && d.direccion_envio && d.pago_estado === 'pagado'
            && ['confirmado', 'procesando'].concat(d.numero_guia ? [] : ['enviado']).includes(d.estado));
    }

    async function guia() {
        const d = actual;
        const datos = await pedirGuia({ titulo: `${d.numero_guia ? 'Corregir' : 'Agregar'} la guía de ${d.numero_orden}`, d });
        if (!datos) return;
        try {
            const r = await api(`/admin/pedidos/${d.id}/guia`, { method: 'PUT', body: datos });
            refrescar(r.message);
        } catch (e) { toast(e.message, 'error'); }
    }

    async function abrir(id, opciones = {}) {
        if (opciones.onCambio) onCambio = opciones.onCambio;
        try {
            const [pedido, infoEnvia] = await Promise.all([
                api(`/admin/pedidos/${id}`),
                api(`/admin/pedidos/${id}/envia`).catch(() => null),
            ]);
            actual = pedido;
            actual.envia = infoEnvia;
        } catch (e) { toast(e.message, 'error'); return; }
        await cargarPaqueterias();
        const el = overlay();
        pintar();
        el.classList.add('open');
    }

    function pipeline(d, editable) {
        if (d.estado === 'cancelado') {
            return `<div class="pago-box" style="border-color:var(--danger);background:color-mix(in srgb,var(--danger) 8%,transparent)">
                <h4>${ic('x', 15)} Pedido cancelado</h4>
                <div class="pb-sub" style="margin:0">El stock, las garantías y los puntos de este pedido ya se regresaron. La cancelación es definitiva.</div>
            </div>`;
        }
        const iAct = FLUJO.indexOf(d.estado);
        const completo = d.estado === 'entregado';
        return `
            <div class="pipe">
                ${FLUJO.map((e, i) => {
                    const done = completo || i < iAct;
                    const act = !done && i === iAct;
                    return `<div class="pipe-step ${done ? 'done' : ''} ${act ? 'actual' : ''}" ${editable ? `onclick="GestionPedido.mover('${e}')"` : 'style="cursor:default"'} title="${ETIQUETA[i]}">
                        <div class="pd">${done ? ic('check', 13) : i + 1}</div><div class="pl">${ETIQUETA[i]}</div>
                    </div>`;
                }).join('')}
            </div>
            ${editable && CANCELABLES.includes(d.estado) ? `<div style="text-align:right;margin-top:-8px">
                <button class="btn btn-ghost btn-sm" style="color:var(--danger)" onclick="GestionPedido.cancelar()">Cancelar pedido</button>
            </div>` : ''}`;
    }

    function bloquePago(d, editable) {
        if (d.estado === 'cancelado') return '';
        if (d.pago_estado === 'pendiente') {
            return `<div class="pago-box pendiente">
                <h4>${ic('clock', 15)} Pago pendiente · ${d.metodo_pago || ''}</h4>
                <div class="pb-ref">${d.pago_referencia || '—'}</div>
                <div class="pb-sub">${d.pago_reportado ? 'El cliente reportó que ya pagó. Verifica y registra el pago.' : 'Aún no se registra el pago. El envío avanza cuando se cobre.'}</div>
                ${editable ? `<button class="btn btn-primary btn-cobro" onclick="GestionPedido.registrarPago()">${ic('check', 15)} Marcar pago recibido</button>` : ''}
            </div>`;
        }
        return `<div class="pago-box pagado">
            <h4>${ic('check', 15)} Pago confirmado</h4>
            <div class="pb-sub" style="margin:0">${d.metodo_pago || '—'} · ${formatoFecha(d.fecha_confirmacion || d.fecha_pedido)}</div>
        </div>`;
    }

    function bloqueCliente(d) {
        if (!d.cliente_id) {
            return `<div class="card" style="padding:12px 14px;margin:0 0 14px;background:var(--bg-panel-2)">
                <div style="font-size:.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.04em">Cliente (CRM)</div>
                <strong>Cliente eliminado</strong>
                <div style="font-size:.8rem;color:var(--text-muted)">El cliente se borró del CRM; el pedido se conserva por ser una venta registrada.</div>
            </div>`;
        }
        return `<div class="card" style="padding:12px 14px;margin:0 0 14px;background:var(--bg-panel-2)">
            <div style="display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap">
                <div>
                    <div style="font-size:.72rem;color:var(--text-muted);text-transform:uppercase;letter-spacing:.04em">Cliente (CRM)</div>
                    <strong>${d.cliente_nombre}</strong>
                    <div style="font-size:.8rem;color:var(--text-muted)">${[d.cliente_empresa, d.cliente_correo, d.cliente_telefono].filter(Boolean).join(' · ')}</div>
                </div>
                <div style="text-align:right;font-size:.8rem">
                    <span class="origen-pill">${d.cliente_etapa}</span>
                    <div style="color:var(--text-muted);margin-top:4px">${d.cliente_compras} compra${d.cliente_compras === 1 ? '' : 's'} · ${formatoMoneda(d.cliente_valor)} · ${d.cliente_puntos} pts</div>
                </div>
            </div>
            <button class="btn btn-ghost btn-sm" style="padding-left:0;margin-top:6px" onclick="GestionPedido.historial()">${ic('clock', 14)} Ver historial de compras</button>
            <div id="mgp-historial"></div>
        </div>`;
    }

    function bloqueMovimientos(d) {
        if (!d.movimientos || d.movimientos.length === 0) return '';
        return `<details style="margin-top:14px">
            <summary style="cursor:pointer;font-size:.86rem">${ic('package', 14)} Movimientos de inventario que generó (${d.movimientos.length})</summary>
            <div class="table-wrap" style="margin-top:8px"><table><tbody>${d.movimientos.map((m) => `
                <tr>
                    <td style="font-size:.78rem">${formatoFecha(m.fecha)}</td>
                    <td>${m.producto_nombre}</td>
                    <td class="mono" style="color:${m.tipo === 'entrada' ? 'var(--success)' : 'var(--danger)'}">${m.tipo === 'entrada' ? '+' : '−'}${m.cantidad}</td>
                    <td style="font-size:.78rem;color:var(--text-muted)">${m.motivo}${m.usuario_nombre ? ' · ' + m.usuario_nombre : ''}</td>
                </tr>`).join('')}</tbody></table></div>
        </details>`;
    }

    // Procesos internos (ERP): cada paso que vivió la orden, automático o
    // hecho por alguien del equipo (tabla procesos_erp).
    function bloqueProcesos(d) {
        if (!d.procesos || d.procesos.length === 0) return '';
        return `<details style="margin-top:14px" ${d.origen === 'erp' ? 'open' : ''}>
            <summary style="cursor:pointer;font-size:.86rem">${ic('layers', 14)} Procesos internos de la orden (${d.procesos.length})</summary>
            <ol style="list-style:none;margin:8px 0 0;padding:0">${d.procesos.map((p) => `
                <li style="display:flex;gap:10px;padding:6px 0;border-bottom:1px solid var(--line);font-size:.82rem">
                    <span style="color:${p.automatico ? 'var(--success)' : 'var(--accent)'}" title="${p.automatico ? 'Automático' : 'Manual'}">${ic(p.automatico ? 'check' : 'user', 14)}</span>
                    <span style="flex:1">${p.descripcion}
                        <span style="display:block;font-size:.74rem;color:var(--text-muted)">${formatoFecha(p.fecha)} · ${p.automatico ? 'automático' : 'manual'}${p.usuario_nombre ? ' · ' + p.usuario_nombre : ''}</span>
                    </span>
                </li>`).join('')}</ol>
        </details>`;
    }

    function pintar() {
        const d = actual;
        const editable = puedeGestionar();
        document.getElementById('mgp-body').innerHTML = `
            <button class="modal-close" onclick="GestionPedido.cerrar()">${ic('x', 18)}</button>
            <h3 style="margin-bottom:2px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">${d.numero_orden} ${pillOrigen(d.origen)}</h3>
            <p style="margin:0 0 12px;color:var(--text-muted);font-size:.84rem">
                ${formatoFecha(d.fecha_pedido)}${d.registrado_por ? ' · capturó ' + d.registrado_por : ''} · ${d.direccion_envio || 'Sin dirección de envío'}
            </p>
            ${bloqueCliente(d)}
            <label class="sim-lbl">Estado del pedido</label>
            ${pipeline(d, editable)}
            ${bloquePago(d, editable)}
            ${bloqueGuia(d, editable)}
            <div class="table-wrap" style="margin-bottom:12px">
                <table>
                    <thead><tr><th>Producto</th><th>Cant.</th><th>P. unit.</th><th>Subtotal</th><th title="Stock actual en el inventario (SCM)">Stock</th></tr></thead>
                    <tbody>${d.items.map((i) => `
                        <tr>
                            <td>${i.nombre}${i.garantia_plan ? `<div style="font-size:.74rem;color:var(--text-muted)">${i.garantia_plan}</div>` : ''}</td>
                            <td class="mono">${i.cantidad}</td>
                            <td class="mono">${formatoMoneda(i.precio_unitario)}</td>
                            <td class="mono">${formatoMoneda(i.subtotal)}</td>
                            <td class="mono ${i.stock === 0 ? 'stock-out' : i.stock <= i.stock_minimo ? 'stock-low' : 'stock-ok'}">${i.stock}</td>
                        </tr>`).join('')}
                    </tbody>
                </table>
            </div>
            ${fila('Subtotal', formatoMoneda(d.subtotal))}
            ${Number(d.descuento_promocion) > 0 ? fila('Promociones', '-' + formatoMoneda(d.descuento_promocion), 'color:var(--success)') : ''}
            ${impuestosDe(d).map((t) => fila(`${t.nombre} (${Number(t.porcentaje)}%)`, formatoMoneda(t.monto), 'color:var(--text-muted)')).join('')}
            ${fila('Envío', Number(d.envio) === 0 ? 'Gratis' : formatoMoneda(d.envio), 'color:var(--text-muted)')}
            ${Number(d.descuento) > 0 ? fila('Descuento Club de puntos', '-' + formatoMoneda(d.descuento), 'color:var(--success)') : ''}
            ${Number(d.descuento_cupon) > 0 ? fila('Cupón de descuento', '-' + formatoMoneda(d.descuento_cupon), 'color:var(--success)') : ''}
            ${fila('Total', formatoMoneda(d.total), 'font-weight:700;font-size:1.05rem')}
            ${d.notas ? `<p style="margin:10px 0 0;font-size:.84rem;color:var(--text-muted)">Notas: ${d.notas}</p>` : ''}
            ${d.garantias && d.garantias.length ? `<p style="margin:10px 0 0;font-size:.8rem;color:var(--text-muted)">Garantías: ${d.garantias.map((g) => `${g.folio} (${g.estado})`).join(', ')}</p>` : ''}
            ${bloqueProcesos(d)}
            ${bloqueMovimientos(d)}
            <a class="btn btn-outline btn-sm" style="width:100%;margin-top:14px" href="/admin/recibo.html?id=${d.id}" target="_blank" rel="noopener">Ver comprobante</a>
        `;
    }

    async function refrescar(mensaje) {
        if (mensaje) toast(mensaje, 'ok');
        await abrir(actual.id);
        if (onCambio) onCambio();
    }

    async function mover(destino) {
        const d = actual;
        if (destino === d.estado) return;
        if (destino === 'pendiente') { toast('Un pedido confirmado no regresa a "pendiente"', 'warn'); return; }
        if (d.pago_estado !== 'pagado') {
            if (await confirmar('Este pedido todavía no está pagado. ¿Registrar el pago ahora para poder avanzarlo?', { okText: 'Registrar pago' })) registrarPago(true);
            return;
        }
        // Los estados solo avanzan (control interno): no se "regresa" un envío.
        if (FLUJO.indexOf(destino) < FLUJO.indexOf(d.estado)) { toast(`Un pedido "${d.estado}" no puede regresar a "${destino}"`, 'warn'); return; }
        const body = { estado: destino };
        // Al enviarlo se captura la guía (obligatoria si va a una dirección):
        // el cliente la recibe en su cuenta y por correo para rastrearlo.
        // Saltar directo a "entregado" también la pide.
        if ((destino === 'enviado' || (destino === 'entregado' && d.estado !== 'enviado' && d.direccion_envio)) && !d.numero_guia) {
            const datos = await pedirGuia({
                titulo: d.direccion_envio ? `¿Con qué paquetería y guía sale ${d.numero_orden}?` : `Guía de ${d.numero_orden} (opcional: el pedido no tiene dirección de envío)`,
                okText: `Marcar ${destino}`, requerida: !!d.direccion_envio, d,
            });
            if (!datos) return;
            if (!datos.generada) Object.assign(body, datos);
        }
        try {
            await api(`/admin/pedidos/${d.id}/estado`, { method: 'PUT', body });
            refrescar(`Estado actualizado a "${destino}"`);
        } catch (e) { toast(e.message, 'error'); }
    }

    async function cancelar() {
        const d = actual;
        if (!(await confirmar(`¿Cancelar ${d.numero_orden}? Se regresa el stock al inventario (con su movimiento), se cancelan sus garantías y se ajustan los puntos del cliente.`, { okText: 'Cancelar pedido', peligro: true }))) return;
        let motivo = '';
        if (d.pago_estado === 'pagado') {
            motivo = await pedirDato('El pedido ya está pagado: ¿por qué se cancela? (queda en la auditoría)', { placeholder: 'Ej. el cliente lo pidió por teléfono; folio de soporte TK-1042', okText: 'Cancelar pedido' });
            if (motivo === null) return;
            if (motivo.trim().length < 5) return toast('Escribe el motivo de la cancelación', 'warn');
        }
        try {
            const r = await api(`/admin/pedidos/${d.id}/estado`, { method: 'PUT', body: { estado: 'cancelado', motivo: motivo.trim() } });
            refrescar(r.message);
        } catch (e) { toast(e.message, 'error'); }
    }

    async function registrarPago(yaConfirmado) {
        const d = actual;
        const comprobante = await pedirDato(`Folio del comprobante de pago de ${d.numero_orden} (${formatoMoneda(d.total)}): número de la transferencia SPEI o del ticket de caja.`,
            { placeholder: 'Ej. 0099812374 o TK-55821', okText: 'Registrar pago' });
        if (comprobante === null) return;
        if (comprobante.trim().length < 4) return toast('Escribe el folio del comprobante', 'warn');
        try {
            const r = await api(`/admin/pedidos/${d.id}/registrar-pago`, { method: 'POST', body: { comprobante: comprobante.trim() } });
            refrescar(r.message + (r.puntos_ganados ? ` (+${r.puntos_ganados} puntos)` : ''));
        } catch (e) { toast(e.message, 'error'); }
    }

    async function historial() {
        const el = document.getElementById('mgp-historial');
        if (el.innerHTML) { el.innerHTML = ''; return; }
        el.innerHTML = '<p style="font-size:.8rem;color:var(--text-muted)">Cargando…</p>';
        try {
            const lista = await api(`/admin/clientes/${actual.cliente_id}/pedidos`);
            el.innerHTML = `<div class="table-wrap" style="margin-top:6px"><table><tbody>${lista.map((p) => `
                <tr style="cursor:pointer;${p.id === actual.id ? 'font-weight:700' : ''}" onclick="GestionPedido.abrir(${p.id})">
                    <td class="mono" style="font-size:.8rem">${p.numero_orden}</td>
                    <td style="font-size:.78rem">${formatoFecha(p.fecha_pedido)}</td>
                    <td class="mono">${formatoMoneda(p.total)}</td>
                    <td><span class="estado-pill e-${p.estado}">${p.estado}</span></td>
                </tr>`).join('')}</tbody></table></div>`;
        } catch (e) { el.innerHTML = `<p style="font-size:.8rem;color:var(--danger)">${e.message}</p>`; }
    }

    // ---------- Guía con la paquetería (Envia.com) ----------
    // Con paquetería elegida en la compra no hay nada que escoger: la guía sale
    // con ese servicio, la dirección que dio el cliente y las cajas que calcula
    // el servidor. Solo se pide lo que falte. "Corregir…" (administrador, con
    // motivo) abre la ventana completa.
    async function generarGuia(d) {
        let info = d.envia;
        try { info = await api(`/admin/pedidos/${d.id}/envia`); } catch (e) { if (!info) { toast(e.message, 'error'); return false; } }
        if (!info.activo) { toast(`Las guías automáticas no están configuradas (falta en el .env: ${info.faltantes.join(', ')})`, 'warn'); return false; }
        if (!info.eleccion) return cotizarGuia(d, info);
        const r = await guiaDelCliente(d, info);
        return r === 'corregir' ? cotizarGuia(d, info) : r;
    }

    function guiaDelCliente(d, info) {
        const el = info.eleccion;
        const esAdmin = (Sesion.usuario() || {}).rol === 'admin';
        return new Promise((resolve) => {
            const ov = document.createElement('div');
            ov.className = 'confirm-overlay';
            ov.innerHTML = `
                <div class="confirm-box" style="max-width:480px;text-align:left;max-height:calc(100vh - 40px);overflow:auto">
                    <p style="margin-bottom:12px;font-weight:600">${ic('truck', 16)} Guía de envío de ${esc(d.numero_orden)}</p>
                    <div class="pago-box" style="margin:0 0 12px;padding:12px">
                        <strong>${esc(el.nombre || el.carrier)}</strong>
                        <span style="display:block;font-size:.78rem;color:var(--text-muted)">La eligió el cliente${el.entrega ? ` · ${esc(el.entrega)}` : ''} · pagó ${formatoMoneda(el.cobrado)} de envío</span>
                    </div>
                    ${GuiaEnvio.resumen(info)}
                    <div data-err style="color:var(--danger);font-size:.8rem;min-height:1.2em;margin:6px 0 10px"></div>
                    <div class="confirm-actions">
                        <button class="btn btn-outline btn-sm" data-x>Cancelar</button>
                        <button class="btn btn-primary btn-sm" data-ok>Generar guía</button>
                    </div>
                    ${esAdmin ? `<button type="button" class="btn btn-ghost btn-sm" data-corregir style="width:100%;margin-top:8px">Corregir la dirección o usar otro servicio…</button>` : ''}
                </div>`;
            document.body.appendChild(ov);
            requestAnimationFrame(() => ov.classList.add('open'));
            const $ = (k) => ov.querySelector(`[data-${k}]`);
            const cerrarV = (val) => { ov.classList.remove('open'); setTimeout(() => ov.remove(), 200); resolve(val); };
            $('x').addEventListener('click', () => cerrarV(false));
            ov.onclick = (e) => { if (e.target === ov) cerrarV(false); };
            if (esAdmin) $('corregir').addEventListener('click', () => cerrarV('corregir'));
            $('ok').addEventListener('click', async () => {
                const f = GuiaEnvio.leer(ov, info);
                if (f.error) { $('err').textContent = f.error; return; }
                const b = $('ok');
                b.disabled = true; b.textContent = 'Generando…'; $('err').textContent = '';
                try {
                    const r = await api(`/admin/pedidos/${d.id}/envia/generar`, { method: 'POST', body: { destino: f.destino } });
                    guiaLista(ov, r, cerrarV);
                } catch (e) { $('err').textContent = e.message; b.disabled = false; b.textContent = 'Generar guía'; }
            });
        });
    }
    function guiaLista(ov, r, cerrarV) {
        toast(r.message, 'ok');
        ov.querySelector('.confirm-box').innerHTML = `
            <p style="margin-bottom:6px;font-weight:600">${ic('check', 16)} Guía lista</p>
            <p style="margin-bottom:14px">${esc(r.transportista)} · <span class="mono">${esc(r.numero_guia)}</span>${r.costo != null ? ` · ${formatoMoneda(r.costo)}` : ''}</p>
            <p style="font-size:.8rem;color:var(--text-muted);margin-bottom:14px">${r.cajas > 1 ? `Son ${r.cajas} cajas: pega en cada una su etiqueta.` : 'Imprime la etiqueta y pégala en la caja.'} El cliente recibe la guía cuando el pedido se marca como enviado.</p>
            <div class="confirm-actions">
                ${r.etiqueta_url ? `<a class="btn btn-outline btn-sm" href="${esc(r.etiqueta_url)}" target="_blank" rel="noopener">${ic('download', 14)} Etiqueta (PDF)</a>` : ''}
                <button class="btn btn-primary btn-sm" data-listo>Listo</button>
            </div>`;
        ov.querySelector('[data-listo]').addEventListener('click', () => cerrarV(true));
        ov.onclick = (e) => { if (e.target === ov) cerrarV(true); };
    }

    // Ventana: destino (con autollenado por código postal), caja, cotización
    // con varias paqueterías y generación de la guía con su etiqueta PDF.
    // Devuelve true si se generó.
    async function cotizarGuia(d, info) {
        const t = info.destino || {};
        const cajas = info.cajas || [];
        const k = cajas[0] || info.paquete || {};
        const varias = cajas.length > 1;
        const el = info.eleccion;
        const campo = (id, etq, val, extra = '') => `<div><label class="sim-lbl">${etq}</label><input class="pd-input" data-f="${id}" value="${esc(val == null ? '' : val)}" ${extra} /></div>`;
        return new Promise((resolve) => {
            const ov = document.createElement('div');
            ov.className = 'confirm-overlay';
            ov.innerHTML = `
                <div class="confirm-box" style="max-width:600px;text-align:left;max-height:calc(100vh - 40px);overflow:auto">
                    <p style="margin-bottom:4px;font-weight:600">${ic('truck', 16)} Guía de envío de ${esc(d.numero_orden)}</p>
                    <p style="font-size:.78rem;color:var(--text-muted);margin:0 0 12px">Revisa el destino y la caja, cotiza y elige el servicio.</p>
                    ${el ? `<div class="pago-box" style="margin:0 0 12px;padding:10px 12px"><strong>El cliente eligió:</strong> ${esc(el.nombre || el.carrier)}${el.entrega ? ` · ${esc(el.entrega)}` : ''}${el.sucursal ? ' · recoge en sucursal' : ''}
                        <span style="display:block;font-size:.76rem;color:var(--text-muted)">Pagó ${formatoMoneda(el.cobrado)} de envío${el.costo != null ? ` · la paquetería lo cotizó en ${formatoMoneda(el.costo)}` : ''}</span></div>` : ''}
                    <label class="sim-lbl" style="font-weight:600;color:var(--text)">Destino</label>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px 10px;margin-bottom:10px">
                        ${campo('nombre', 'Recibe', t.nombre, 'maxlength="80"')}
                        ${campo('telefono', 'Teléfono (10 dígitos)', t.telefono, 'maxlength="15" inputmode="tel"')}
                        ${campo('calle', 'Calle', t.calle, 'maxlength="120"')}
                        ${campo('numero', 'Número exterior', t.numero, 'maxlength="20"')}
                        ${campo('cp', 'Código postal', t.cp, 'maxlength="5" inputmode="numeric"')}
                        ${campo('colonia', 'Colonia', t.colonia, 'maxlength="100" list="gg-colonias"')}
                        ${campo('ciudad', 'Ciudad o municipio', t.ciudad, 'maxlength="80"')}
                        <div><label class="sim-lbl">Estado</label><select class="pd-input" data-f="estado">
                            <option value="">Elige…</option>
                            ${(info.estados || []).map((e) => `<option value="${e.codigo}" ${e.codigo === t.estado ? 'selected' : ''}>${esc(e.nombre)}</option>`).join('')}
                        </select></div>
                        <div style="grid-column:1/-1">${campo('referencias', 'Referencias (interior, entre calles…)', t.referencias, 'maxlength="120"').replace(/^<div>|<\/div>$/g, '')}</div>
                    </div>
                    <datalist id="gg-colonias"></datalist>
                    <label class="sim-lbl" style="font-weight:600;color:var(--text)">${varias ? `${cajas.length} cajas` : 'Caja'}</label>
                    ${varias ? `<p style="font-size:.8rem;margin:0 0 4px">${cajas.map(GuiaEnvio.caja).join('<br>')}</p>` : ''}
                    <div style="display:${varias ? 'none' : 'grid'};grid-template-columns:repeat(4,1fr);gap:8px 10px;margin-bottom:4px">
                        ${campo('peso', 'Peso (kg)', k.peso, 'type="number" min="0.1" step="0.1"')}
                        ${campo('largo', 'Largo (cm)', k.largo, 'type="number" min="1"')}
                        ${campo('ancho', 'Ancho (cm)', k.ancho, 'type="number" min="1"')}
                        ${campo('alto', 'Alto (cm)', k.alto, 'type="number" min="1"')}
                    </div>
                    <p style="font-size:.76rem;color:var(--text-muted);margin:0 0 12px">Contenido: ${esc(info.contenido)} · valor declarado ${formatoMoneda(info.valor)} · peso y cajas calculados con los productos</p>
                    <button class="btn btn-outline btn-sm" data-cotizar style="width:100%">${ic('search', 14)} Cotizar con ${esc((info.paqueterias || []).map((p) => p.nombre).join(', '))}</button>
                    <div data-opciones style="margin-top:10px"></div>
                    <div data-motivo hidden style="margin-top:10px">
                        <label class="sim-lbl">Motivo del cambio (queda en la bitácora y la auditoría)</label>
                        <textarea class="pd-input" data-f-motivo rows="2" maxlength="300" placeholder="Ej. el servicio que eligió ya no llega a ese código postal"></textarea>
                    </div>
                    <div data-err style="color:var(--danger);font-size:.8rem;min-height:1.2em;margin:6px 0 10px"></div>
                    <div class="confirm-actions">
                        <button class="btn btn-outline btn-sm" data-x>Cancelar</button>
                        <button class="btn btn-primary btn-sm" data-ok disabled>Generar guía</button>
                    </div>
                </div>`;
            document.body.appendChild(ov);
            requestAnimationFrame(() => ov.classList.add('open'));
            const $ = (k2) => ov.querySelector(`[data-${k2}]`);
            const f = (n) => ov.querySelector(`[data-f="${n}"]`);
            const err = (m) => { $('err').textContent = m || ''; };
            const cerrarV = (val) => { ov.classList.remove('open'); setTimeout(() => ov.remove(), 200); resolve(val); };
            let opciones = [];
            let elegida = -1;   // índice del servicio que eligió el cliente en las opciones
            const esAdmin = (Sesion.usuario() || {}).rol === 'admin';
            // Otro servicio distinto al que eligió (y pagó) el cliente: solo admin y con motivo.
            function revisarCambio() {
                const sel = ov.querySelector('input[name="gg-op"]:checked');
                const cambia = !!(el && sel && Number(sel.value) !== elegida);
                $('motivo').hidden = !(el && sel && esAdmin);   // corregir lo que eligió el cliente siempre lleva motivo
                if (cambia && !esAdmin) { err(`El cliente eligió y pagó ${el.nombre || 'otro servicio'}. Solo un administrador puede generar la guía con uno distinto.`); $('ok').disabled = true; return; }
                err(''); $('ok').disabled = !sel;
            }
            const datos = () => ({
                destino: Object.fromEntries(['nombre', 'telefono', 'calle', 'numero', 'cp', 'colonia', 'ciudad', 'estado', 'referencias'].map((n) => [n, f(n).value.trim()])),
                paquete: varias ? undefined : Object.fromEntries(['peso', 'largo', 'ancho', 'alto'].map((n) => [n, Number(f(n).value)])),
            });
            // Si cambia el destino o la caja, la cotización anterior ya no vale.
            const invalidar = () => { if (opciones.length) { opciones = []; $('opciones').innerHTML = ''; $('ok').disabled = true; $('motivo').hidden = true; } };
            ov.querySelectorAll('[data-f]').forEach((el) => el.addEventListener('input', invalidar));

            // Código postal → ciudad, estado y colonias.
            let cpConsultado = '';
            async function llenarCP() {
                const cp = f('cp').value.replace(/\D/g, '');
                if (cp.length !== 5 || cp === cpConsultado) return;
                cpConsultado = cp;
                try {
                    const z = await api(`/admin/envios/cp/${cp}`);
                    if (z.ciudad) f('ciudad').value = z.ciudad;
                    if (z.estado) f('estado').value = z.estado;
                    document.getElementById('gg-colonias').innerHTML = (z.colonias || []).map((c) => `<option value="${esc(c)}">`).join('');
                    if (!f('colonia').value && z.colonias && z.colonias.length === 1) f('colonia').value = z.colonias[0];
                    err('');
                } catch (e) { err(e.message); }
            }
            f('cp').addEventListener('input', llenarCP);
            if (/^\d{5}$/.test(t.cp || '') && (!t.ciudad || !t.estado)) llenarCP();
            else if (el && t.calle && t.numero && t.colonia) setTimeout(() => $('cotizar').click(), 0);   // ya viene todo: cotiza de una vez

            $('cotizar').addEventListener('click', async () => {
                err('');
                const b = $('cotizar');
                b.disabled = true; b.textContent = 'Cotizando…';
                try {
                    const r = await api(`/admin/pedidos/${d.id}/envia/cotizar`, { method: 'POST', body: datos() });
                    opciones = r.opciones;
                    elegida = el ? opciones.findIndex((o) => o.carrier === el.carrier && o.servicio === el.servicio) : -1;
                    // Si el cliente ya eligió, solo se ve su servicio; los demás quedan
                    // detrás de "Usar otro servicio" (solo administrador, con motivo).
                    const fila = (o, i) => `
                            <label style="display:flex;gap:10px;align-items:center;padding:8px 10px;border:1px solid ${i === elegida ? 'var(--accent-light)' : 'var(--line)'};border-radius:8px;cursor:pointer">
                                <input type="radio" name="gg-op" value="${i}" ${i === elegida || (!el && i === 0) ? 'checked' : ''} />
                                <span style="flex:1"><strong>${esc(o.paqueteria)}</strong> · ${esc(o.descripcion)}${i === elegida ? ' <em style="font-size:.74rem;color:var(--accent-light)">(la eligió el cliente)</em>' : ''}
                                    ${o.entrega ? `<span style="display:block;font-size:.76rem;color:var(--text-muted)">${esc(o.entrega)}</span>` : ''}</span>
                                <span class="mono" title="Lo que cobra la paquetería a Kozmok por la guía">${formatoMoneda(o.precio)}</span>
                            </label>`;
                    const soloElegida = elegida >= 0;
                    $('opciones').innerHTML = `
                        <div style="display:flex;flex-direction:column;gap:6px">${soloElegida ? fila(opciones[elegida], elegida) : opciones.map(fila).join('')}</div>
                        ${soloElegida ? `<p style="font-size:.76rem;color:var(--text-muted);margin:6px 0 0">El precio es lo que la paquetería le cobra a Kozmok por la guía; al cliente no se le cobra nada más (ya pagó ${formatoMoneda(el.cobrado)} de envío).</p>
                            ${esAdmin && opciones.length > 1 ? `<button type="button" class="btn btn-ghost btn-sm" data-otros style="padding-left:0">Usar otro servicio…</button>` : ''}` : ''}
                        ${!soloElegida && r.sin_servicio && r.sin_servicio.length ? `<p style="font-size:.74rem;color:var(--text-muted);margin:6px 0 0">Sin servicio a este destino: ${r.sin_servicio.map((x) => esc(x.paqueteria)).join(', ')}.</p>` : ''}`;
                    const otros = ov.querySelector('[data-otros]');
                    if (otros) otros.addEventListener('click', () => {
                        otros.parentElement.querySelector('div').innerHTML = opciones.map(fila).join('');
                        otros.remove();
                        ov.querySelectorAll('input[name="gg-op"]').forEach((r2) => r2.addEventListener('change', revisarCambio));
                    });
                    ov.querySelectorAll('input[name="gg-op"]').forEach((r2) => r2.addEventListener('change', revisarCambio));
                    revisarCambio();
                    if (el && elegida < 0) err(esAdmin ? 'El servicio que eligió el cliente ya no aparece: elige otro y escribe el motivo.'
                        : 'El servicio que eligió el cliente ya no aparece; un administrador debe generar la guía con otro.');
                } catch (e) { err(e.message); }
                b.disabled = false; b.innerHTML = `${ic('search', 14)} Cotizar de nuevo`;
            });

            $('ok').addEventListener('click', async () => {
                const sel = ov.querySelector('input[name="gg-op"]:checked');
                if (!sel) return err('Elige un servicio');
                const o = opciones[Number(sel.value)];
                const motivo = $('motivo').hidden ? '' : ov.querySelector('[data-f-motivo]').value.trim();
                if (!$('motivo').hidden && motivo.length < 10) return err('Escribe el motivo (mínimo 10 caracteres)');
                const b = $('ok');
                b.disabled = true; b.textContent = 'Generando…';
                err('');
                try {
                    const r = await api(`/admin/pedidos/${d.id}/envia/generar`, { method: 'POST',
                        body: { ...datos(), carrier: o.carrier, servicio: o.servicio, servicio_nombre: o.descripcion, motivo_cambio: motivo || undefined } });
                    guiaLista(ov, r, cerrarV);
                } catch (e) {
                    err(e.message);
                    b.disabled = false; b.textContent = 'Generar guía';
                }
            });
            $('x').addEventListener('click', () => cerrarV(false));
            ov.onclick = (e) => { if (e.target === ov) cerrarV(false); };
        });
    }

    async function cancelarGuia() {
        const d = actual;
        if (!(await confirmar(`¿Cancelar la guía ${d.numero_guia} de ${d.transportista}? La paquetería ya no la recoge y el pedido queda sin guía.`, { okText: 'Cancelar guía', peligro: true }))) return;
        try {
            const r = await api(`/admin/pedidos/${d.id}/envia/cancelar`, { method: 'POST' });
            refrescar(r.message);
        } catch (e) { toast(e.message, 'error'); }
    }

    // Recorrido del paquete según la paquetería (se abre y cierra).
    async function recorrido() {
        const el = document.getElementById('mgp-recorrido');
        if (!el) return;
        if (el.innerHTML) { el.innerHTML = ''; return; }
        el.innerHTML = '<p style="font-size:.8rem;color:var(--text-muted);margin:8px 0 0">Consultando a la paquetería…</p>';
        try {
            const r = await api(`/admin/pedidos/${actual.id}/rastreo?actualizar=1`);
            el.innerHTML = htmlRecorrido(r);
        } catch (e) { el.innerHTML = `<p style="font-size:.8rem;color:var(--danger);margin:8px 0 0">${esc(e.message)}</p>`; }
    }
    const fechaEnvio = (f) => (f ? formatoFechaHora(String(f).replace(' ', 'T')) : '');
    function htmlRecorrido(r) {
        if (!r || !r.con_recorrido) return '';
        const ev = r.eventos || [];
        return `<div style="margin-top:10px;font-size:.82rem">
            <div><strong>${esc(r.estado || 'Guía creada')}</strong>${r.entrega_estimada ? ` · entrega estimada ${formatoFecha(String(r.entrega_estimada).slice(0, 10))}` : ''}</div>
            ${ev.length ? `<ol style="list-style:none;margin:6px 0 0;padding:0">${ev.map((e) => `
                <li style="padding:5px 0;border-bottom:1px solid var(--line)">${esc(e.evento)}${e.descripcion ? ` — ${esc(e.descripcion)}` : ''}
                    <span style="display:block;font-size:.74rem;color:var(--text-muted)">${fechaEnvio(e.fecha)}${e.lugar ? ' · ' + esc(e.lugar) : ''}</span></li>`).join('')}</ol>`
            : '<p style="color:var(--text-muted);margin:4px 0 0">Todavía no hay movimientos: el primero aparece cuando la paquetería recoge el paquete.</p>'}
            ${r.actualizado ? `<div style="font-size:.72rem;color:var(--text-muted);margin-top:4px">Consultado ${formatoFechaHora(r.actualizado)}</div>` : ''}
        </div>`;
    }

    // Al día sin recargar: el estado también cambia desde otra pestaña, otra
    // persona, la tienda o la paquetería. Cada EN_VIVO_MS, y al volver a la
    // ventana, se recarga la lista de la página (enVivo) y, si el pedido
    // abierto cambió, también su ventana (sin interrumpir si hay otra encima).
    const EN_VIVO_MS = 15000;
    let recargarLista = null, revisando = false, ultima = Date.now();
    const huella = (d) => JSON.stringify([d.estado, d.pago_estado, d.pago_reportado, d.numero_guia, d.transportista]);
    async function ponerAlDia() {
        if (document.hidden || revisando) return;
        revisando = true; ultima = Date.now();
        try {
            if (recargarLista) await recargarLista();
            const el = document.getElementById('modal-gestion-pedido');
            if (el && el.classList.contains('open') && actual && !document.querySelector('.confirm-overlay')) {
                const antes = actual;
                const d = await api(`/admin/pedidos/${antes.id}`);
                if (actual === antes && huella(d) !== huella(antes) && el.classList.contains('open') && !document.querySelector('.confirm-overlay')) {
                    await abrir(antes.id);
                    if (d.estado !== antes.estado) toast(`${d.numero_orden} cambió a "${d.estado}"`, 'info');
                    if (onCambio && !recargarLista) onCambio();
                }
            }
        } catch { /* sin conexión: se intenta en la siguiente vuelta */ } finally { revisando = false; }
    }
    setInterval(ponerAlDia, EN_VIVO_MS);
    const alVolver = () => { if (Date.now() - ultima > 2000) ponerAlDia(); };
    document.addEventListener('visibilitychange', alVolver);
    window.addEventListener('focus', alVolver);
    function enVivo(fn) { recargarLista = fn; }

    window.GestionPedido = { enVivo, abrir, cerrar, mover, cancelar, guia, registrarPago: () => registrarPago(false), historial,
        generar: async () => { if (await generarGuia(actual)) refrescar(); }, cancelarGuia, cancelarPendiente, recorrido };
})();
