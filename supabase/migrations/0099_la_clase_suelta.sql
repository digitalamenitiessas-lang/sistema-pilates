-- ============================================================
-- 0099 — La clase suelta
--
-- EL PEDIDO (el estudio, vía Matías, 22/12)
--
-- "No es fijo, por ahí hay personas que están por unos días en Tucumán y
-- quieren hacer clases sueltas. Estamos cobrando $15.000 la clase en
-- efectivo." Y de Matías: si es socia, su plan; si no, "sólo poder
-- registrar el cobro y anotarlo ahí", sin crearle un portal.
--
-- LO QUE HABÍA
--
-- Se podía, en cuatro pasos y tres pantallas: crear la ficha, reservar,
-- que la base rechace por falta de plan, autorizar una excepción
-- escribiendo el motivo, y cargar aparte un "Otro cobro". El cobro y la
-- reserva no se conocían: nada decía si esa persona había pagado esa
-- clase, y si alguien se olvidaba del último paso, no quedaba deuda.
--
-- LO QUE HACE
--
-- `anotar_clase_suelta` deja las tres cosas en una transacción: la ficha
-- —si no existía, con nombre y teléfono—, la reserva en esa clase y su
-- cobro pendiente. Cobrarlo es el "Cobrar" de siempre (`cobrar_cuota`):
-- el medio de pago, el redondeo, el comprobante y la caja salen por el
-- mismo camino que una cuota. Si paga cuando viene, queda pendiente con
-- vencimiento el día de la clase, y el proceso diario avisa al otro día
-- si nadie lo cobró.
--
-- POR QUÉ NO ES UN PLAN DE UNA CLASE
--
-- Es lo primero que se miró, porque no llevaba desarrollo. Pero una
-- membresía trae consigo todo lo de una clienta: la cuota de renovación
-- que emite el proceso diario, los avisos de "tu membresía vence", el
-- tablero contándola como "cliente por recuperar" a los quince días, y
-- el plan publicado en la web al lado de los mensuales. Nada de eso es
-- cierto de quien está de paso.
--
-- CÓMO ENTRA SIN PLAN
--
-- Por la excepción autorizada que ya existe (0046), con el motivo fijo
-- 'Clase suelta'. `consumir_clase` no se toca: es el trigger más
-- delicado del sistema y ya sabe anotar a alguien sin membresía, no
-- descontarle a nadie y dejar la firma de quien lo hizo. La pantalla
-- reconoce ese motivo y dice "Clase suelta" en vez de "Excepción".
--
-- Y por lo mismo, a quien tiene clases en su plan no se le cobra una
-- suelta: la excepción se descartaría y la clase saldría del plan, con
-- el cobro puesto igual. Se rechaza antes y se dice qué hacer. Con el
-- plan agotado o vencido, sí se puede.
--
-- SI CANCELA SIN HABER PAGADO
--
-- El cobro pendiente se anula solo, salvo que la cancelación sea fuera
-- de plazo: ahí la clase se pierde para cualquiera (0029), y si se le
-- cobra o se le perdona lo decide el estudio desde Pagos. Lo ya cobrado
-- no se toca nunca: devolver plata es una decisión.
--
-- EL PRECIO
--
-- Un parámetro, en Configuración → Cobros. Es precio de LISTA, como el
-- de los planes: el medio de pago lo ajusta. Con el efectivo al −5% y el
-- redondeo a $50, para que en efectivo sean los $15.000 que cobran hoy,
-- la lista es $15.800. Un taller con precio propio (0017) usa el suyo.
--
-- Ejecutar completo en el SQL Editor del dashboard de Supabase.
-- REQUIERE la 0046, la 0083, la 0085 y la 0097.
-- ============================================================

begin;

set local lock_timeout = '5s';

-- ------------------------------------------------------------
-- 0. EL CHEQUEO ANTES DE TOCAR NADA
-- ------------------------------------------------------------

do $$
begin
  if not exists (select 1 from public.permission_keys where clave = 'reservas.excepcion') then
    raise exception 'Falta la clave reservas.excepcion. Revisar si corrió la 0046.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'payments' and column_name = 'origen') then
    raise exception 'Falta payments.origen. Revisar si corrió la 0083.';
  end if;
  -- Sin la 0085, marcarle presente a quien entró por excepción le pide a
  -- la profesora un permiso que no tiene.
  if not exists (select 1 from pg_proc
                  where oid = to_regprocedure('public.consumir_clase()')
                    and prosrc like '%v_ya_autorizada%') then
    raise exception 'consumir_clase no es la de la 0085. Revisar si corrió.';
  end if;
  if to_regprocedure('public.exigir_cliente_activo()') is null then
    raise exception 'Falta exigir_cliente_activo(). Revisar si corrió la 0097.';
  end if;
end
$$;

-- ------------------------------------------------------------
-- 1. El precio
-- ------------------------------------------------------------

insert into public.studio_settings
  (key, value, kind, options, label, help, group_key, sort_order, is_public, rige)
values
  ('single_class_price', '15800', 'number', '{}',
   'Precio de la clase suelta ($)',
   'Para quien viene por una clase, sin plan. Es el precio de lista: el medio de pago lo ajusta igual que a los planes. Con $15.800, en efectivo se cobran $15.000.',
   'cobros', 5, false, true)
on conflict (key) do nothing;

-- ------------------------------------------------------------
-- 2. Qué reserva paga un cobro
--
-- Del lado del cobro y no de la reserva: la política "alumno cancela"
-- (0005) deja a la clienta escribir sus propias reservas y no mira qué
-- columnas, así que un puntero ahí lo podría cambiar ella. Los cobros no
-- los escribe.
-- ------------------------------------------------------------

alter table public.payments
  add column if not exists reserva_id uuid references public.reservations (id) on delete set null;

comment on column public.payments.reserva_id is
  'La reserva que paga este cobro, si es una clase suelta (0099). Nulo en cuotas y en "Otro cobro".';

-- Una clase suelta se cobra una vez.
create unique index if not exists payments_reserva_viva
  on public.payments (reserva_id)
  where reserva_id is not null and status <> 'anulado';

-- ------------------------------------------------------------
-- 3. Anotar y dejar el cobro
-- ------------------------------------------------------------

create or replace function public.anotar_clase_suelta(
  p_class    uuid,
  p_date     date,
  p_student  uuid default null,
  p_nombre   text default null,
  p_telefono text default null
)
returns table (cliente uuid, reserva uuid, cobro uuid, concepto text, precio numeric, vence date, pagada boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  v_hoy     date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
  v_clase   record;
  v_txt     text;
  v_nombre  text := btrim(regexp_replace(coalesce(p_nombre, ''), '\s+', ' ', 'g'));
  v_previa  record;
  v_vivo    record;
  v_mem     uuid;
  v_quedan  int;
  v_sellada uuid;
begin
  -- Corre como dueña, así que las políticas no la miran: cada cosa que
  -- escribe pide acá la clave que pediría por su camino de siempre.
  if not public.can('reservas.crear') or not public.can('reservas.excepcion') then
    raise exception 'No tenés permiso para anotar una clase suelta.';
  end if;
  if not public.can('pagos.registrar') then
    raise exception 'No tenés permiso para registrar cobros.';
  end if;

  select cs.id, cs.active, cs.price into v_clase
    from public.class_sessions cs where cs.id = p_class;
  if not found or not v_clase.active then
    raise exception 'Esa clase no está en la grilla.';
  end if;
  if p_date is null then
    raise exception 'Falta la fecha de la clase.';
  end if;

  -- El precio lo pone la base. Lo que muestra la pantalla es una vista
  -- previa de este mismo número.
  precio := nullif(v_clase.price, 0);
  if precio is null then
    v_txt := public.param('single_class_price', '');
    if v_txt ~ '^[0-9]+(\.[0-9]{1,2})?$' then
      precio := v_txt::numeric;
    end if;
  end if;
  if coalesce(precio, 0) <= 0 then
    raise exception 'Falta cargar el precio de la clase suelta, en Configuración → Cobros.';
  end if;

  -- ---- Quién viene ----
  if p_student is not null then
    select s.id into cliente from public.students s where s.id = p_student;
    if not found then
      raise exception 'Esa ficha no existe.';
    end if;
  else
    if not public.can('alumnos.crear') then
      raise exception 'No tenés permiso para cargar a alguien nuevo.';
    end if;
    if length(v_nombre) < 3 then
      raise exception 'Escribí el nombre y el apellido de quien viene.';
    end if;
    -- Quien vuelve por una segunda clase ya tiene su ficha. Además frena
    -- el doble clic: la segunda vez encuentra a la primera.
    if exists (select 1 from public.students s
                where s.active and lower(btrim(regexp_replace(s.name, '\s+', ' ', 'g'))) = lower(v_nombre)) then
      raise exception 'Ya hay una ficha a nombre de %: elegila de la lista. Si es otra persona, agregale algo al nombre.', v_nombre;
    end if;
    insert into public.students (name, phone)
    values (v_nombre, btrim(coalesce(p_telefono, '')))
    returning id into cliente;
  end if;

  -- ---- Que no la tenga ya, ni la cubra su plan ----
  select r.id, r.status, r.override_reason, r.membership_id into v_previa
    from public.reservations r
   where r.student_id = cliente and r.class_id = p_class and r.date = p_date;
  if found and v_previa.status = 'lista de espera' then
    raise exception 'Ya está en la lista de espera de esa clase: cancelala ahí antes de anotarla como clase suelta.';
  elsif found and v_previa.status <> 'cancelada' then
    raise exception 'Ya está anotada en esa clase.';
  end if;

  v_mem := public.membresia_para(cliente, p_date);
  if v_mem is not null then
    select m.classes_total - (m.classes_used_base + public.consumo_contadas(m.id)) into v_quedan
      from public.memberships m where m.id = v_mem;
    if v_quedan > 0 then
      raise exception 'Le quedan % clases de su plan para esa fecha: anotala con "Reservar lugar" y sale de ahí.', v_quedan;
    end if;
  end if;

  -- ---- La reserva ----
  --
  -- El cupo, el día suspendido, la fecha que no es de esa clase y la
  -- ficha dada de baja los rechazan los triggers de siempre, y se lleva
  -- todo: tampoco queda la ficha nueva.
  if v_previa.id is null then
    insert into public.reservations (student_id, class_id, date, status, override_reason)
    values (cliente, p_class, p_date, 'confirmada', 'Clase suelta')
    returning id, membership_id into reserva, v_sellada;
  elsif v_previa.override_reason = 'Clase suelta' and v_previa.membership_id is null then
    -- La había cancelado y vuelve. La restricción única no deja otra
    -- fila, así que se reactiva la que está. El motivo no se puede
    -- cambiar en un update (0072): por eso sólo las que ya eran sueltas.
    update public.reservations r set status = 'confirmada' where r.id = v_previa.id
    returning r.id, r.membership_id into reserva, v_sellada;
  else
    raise exception 'Ya tuvo una reserva en esa clase y la canceló: no se puede volver a anotar como clase suelta. Elegí otro horario.';
  end if;

  -- El chequeo de arriba y el de `consumir_clase` son la misma cuenta. Si
  -- alguna vez dejan de serlo, que no salga una clase descontada Y cobrada.
  if v_sellada is not null then
    raise exception 'Esa clase la cubre su plan: anotala con "Reservar lugar".';
  end if;

  -- ---- El cobro, pendiente ----
  --
  -- Si volvió a una que ya había pagado —o que quedó debiendo por
  -- cancelar tarde—, el cobro es ése: no se le hace otro.
  select p.id, p.concept, p.amount, p.due_date, p.status into v_vivo
    from public.payments p
   where p.reserva_id = reserva and p.status <> 'anulado';
  if found then
    cobro    := v_vivo.id;
    concepto := v_vivo.concept;
    precio   := v_vivo.amount;
    vence    := v_vivo.due_date;
    pagada   := v_vivo.status = 'pagado';
    return next;
    return;
  end if;

  -- 'suelto' porque no salda ninguna cuota: anularlo no reabre deuda (0083).
  concepto := 'Clase suelta · ' || public.texto_de_la_clase(p_class, p_date);
  vence    := greatest(p_date, v_hoy);
  insert into public.payments (student_id, concept, amount, due_date, status, origen, reserva_id)
  values (cliente, concepto, precio, vence, 'pendiente', 'suelto', reserva)
  returning id into cobro;
  pagada := false;

  return next;
end;
$$;

comment on function public.anotar_clase_suelta(uuid, date, uuid, text, text) is
  'Anota a alguien sin plan en una clase y le deja el cobro pendiente, en una transacción (0099). Si no tiene ficha, la crea con nombre y teléfono; sin portal.';

revoke all on function public.anotar_clase_suelta(uuid, date, uuid, text, text) from public, anon;
grant execute on function public.anotar_clase_suelta(uuid, date, uuid, text, text) to authenticated;

-- ------------------------------------------------------------
-- 4. Si cancela sin haber pagado, no queda debiendo
--
-- Después de la escritura: `cancel_kind` lo decide `consumir_clase`, que
-- corre antes. Cubre todas las puertas por las que se cancela —Reservas,
-- el portal, un feriado (0093), la baja de la ficha (0097)— porque todas
-- terminan en este update.
-- ------------------------------------------------------------

create or replace function public.clase_suelta_cancelada()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_pago uuid;
begin
  update public.payments
     set status = 'anulado',
         notes = concat_ws(' · ', nullif(btrim(coalesce(notes, '')), ''),
                           'Anulada: se canceló la clase')
   where reserva_id = new.id and status = 'pendiente'
  returning id into v_pago;

  -- El mismo sello que deja `anular_cuota` (0083).
  if v_pago is not null then
    insert into public.payment_staff (payment_id, cobrado_at, anulado_por, anulado_at)
    values (v_pago, null, auth.uid(), now())
    on conflict (payment_id) do update
       set anulado_por = excluded.anulado_por,
           anulado_at  = excluded.anulado_at;
  end if;
  return null;
end;
$$;

revoke all on function public.clase_suelta_cancelada() from public, anon, authenticated;

drop trigger if exists reservations_suelta_cancelada on public.reservations;
create trigger reservations_suelta_cancelada
  after update of status on public.reservations
  for each row
  when (new.status = 'cancelada'
        and old.status is distinct from 'cancelada'
        and new.cancel_kind is distinct from 'fuera de plazo')
  execute function public.clase_suelta_cancelada();

-- ------------------------------------------------------------
-- 5. Las comprobaciones
-- ------------------------------------------------------------

do $$
begin
  if has_function_privilege('anon', 'public.anotar_clase_suelta(uuid, date, uuid, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.clase_suelta_cancelada()', 'execute') then
    raise exception 'Una función quedó abierta de más.';
  end if;
  if (select count(*) from public.perm_diff()) <> 0 then
    raise exception 'perm_diff no da cero. No se tocó nada.';
  end if;
end
$$;

commit;

-- Lo que se va a cobrar con cada medio, calculado por la base con los
-- ajustes y el redondeo que rigen hoy. Efectivo tiene que decir 15000.
select pm.name as medio,
       pc.cobrado as clase_suelta
  from public.payment_methods pm
  cross join lateral public.precio_de_cobro(
    public.param('single_class_price', '0')::numeric,
    pm.ajuste_pct, null, null, public.param('price_rounding', 'cincuenta')) pc
 where pm.active
 order by pm.sort_order;

-- ============================================================
-- CÓMO SE USA
--
-- Agenda → la clase → "Clase suelta (sin plan)". El precio se cambia en
-- Configuración → Cobros. Para ver las que hubo:
--
--   select p.concept, s.name, p.status, p.amount, p.method, r.status as reserva
--     from public.payments p
--     join public.students s on s.id = p.student_id
--     left join public.reservations r on r.id = p.reserva_id
--    where p.concept like 'Clase suelta ·%'
--    order by p.created_at desc;
--
-- ------------------------------------------------------------
-- VUELTA ATRÁS (no toca políticas; las reservas y los cobros hechos
-- quedan, sin el vínculo entre ellos)
--
--   begin;
--   drop trigger if exists reservations_suelta_cancelada on public.reservations;
--   drop function if exists public.clase_suelta_cancelada();
--   drop function if exists public.anotar_clase_suelta(uuid, date, uuid, text, text);
--   alter table public.payments drop column if exists reserva_id;
--   delete from public.studio_settings where key = 'single_class_price';
--   commit;
-- ============================================================
