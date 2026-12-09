-- ============================================================
-- 0098 — La promo con horarios, y la promo de un solo medio de pago
--
-- EL PEDIDO (el estudio, vía Matías, 09/12)
--
-- "Todos los meses largamos promos para potenciar algunos turnos
-- específicos, ya sabemos cómo activarlas, pero lo que no se está
-- filtrando es a la alumna que paga esa promo poder reservar únicamente
-- clase en esos horarios específicos. Nos pasó que se agendaron en un
-- turno de promo pero lo cambiaron a otro y no podemos filtrar eso
-- porque lo hacen directamente ellas desde la app."
--
-- La de diciembre es un FE FLOW a $50.000 en vez de $70.000, "pagando en
-- efectivo", "en clases seleccionadas": lunes y miércoles a las 7, 10,
-- 12, 16 y 20; martes y jueves de 7 a 12, 16 y 20.
--
-- Hasta acá una promo decía cuánto se descuenta, cuándo y a qué planes
-- (0079). No decía nada de qué se puede hacer DESPUÉS con lo que se
-- pagó, y el medio de pago sólo entraba en la cuenta (0086), nunca como
-- condición. Las dos cosas del cartel —los horarios y el efectivo—
-- quedaban en la palabra del mostrador.
--
-- LA DECISIÓN QUE ORDENA TODO: LA RESTRICCIÓN SALE DEL COBRO
--
-- No se guarda en la membresía. Una membresía queda atada a los horarios
-- de una promo mientras tenga un cobro VIVO hecho con esa promo
-- (`payments.status = 'pagado'`). Es el mismo criterio con el que la
-- 0079 cuenta los usos: si el cobro se anula, la restricción se levanta
-- sola, y si se vuelve a cobrar con la promo, vuelve. Guardarla aparte
-- sería un dato más que anular el cobro tendría que acordarse de borrar.
--
-- Y NO se mira si la promo sigue encendida. El estudio la apaga cuando
-- termina el mes, pero quien la pagó el 28 sigue usando ese período
-- hasta fin del mes siguiente, y la condición con la que compró no se
-- termina porque el cartel se descolgó.
--
-- Lo que sí se lee en vivo es la LISTA de clases de la promo: si el
-- estudio la corrige —se olvidó de las 16, agrega un horario nuevo—, la
-- corrección alcanza también a quienes ya la pagaron. Es lo que se
-- quiere: el error era del cartel, no de ellas.
--
-- QUIÉN QUEDA FRENADO
--
-- La clienta, desde la app: reservar, anotarse en la lista de espera,
-- aceptar un lugar que se liberó, volver a una clase que había cancelado
-- y tomar un horario fijo. Las cinco puertas, porque la del pedido —"lo
-- cambiaron a otro"— es cancelar y reservar otra, y cerrar sólo la
-- reserva dejaría abierta la de reactivar.
--
-- Recepción y admin NO quedan frenados (decisión de Matías, 09/12): una
-- clase suspendida, un feriado o una excepción que el estudio decide dar
-- se cargan desde el mostrador como siempre. Es el mismo escape por
-- permiso que tiene el corte por horario de la 0038, con las mismas
-- claves. La regla es sobre lo que la clienta hace sola.
--
-- AL COBRAR: SI YA TIENE COSAS FUERA, EL COBRO NO PASA
--
-- Una clienta puede llegar al mostrador con reservas ya hechas —o con un
-- horario fijo de antes— en clases que la promo no incluye. Cobrarle la
-- promo así sería empezar el período con el problema del pedido ya
-- puesto. Por eso `cobrar_cuota` rechaza y dice cuáles son: recepción
-- las cambia y vuelve a cobrar (decisión de Matías, 09/12). Cuenta sólo
-- lo que todavía no empezó: lo que ya pasó, pasó.
--
-- UNA PROMO CON HORARIOS LLEVA CÓDIGO
--
-- Una automática se aplica sola a todo el que paga ese plan (0079). Con
-- horarios, eso ataría a esos horarios a gente que no eligió la promo y
-- que se enteraría cuando el portal no la deje reservar. La base exige
-- el código: quien la usa la pidió, sabiendo lo que compra.
--
-- EL MEDIO DE PAGO
--
-- `medios` vacío es "cualquier medio", como `planes` vacío es "cualquier
-- plan". Con medios, un cupón escrito con otro medio se rechaza con su
-- propio texto, y una automática con otro medio no se prueba: se cobra
-- como si no existiera.
--
-- LO QUE NO HACE
--
-- El cartel dice "días fijos lunes y miércoles o martes y jueves". Esta
-- versión no hace cumplir la combinación: la clienta elige entre los
-- horarios de la promo. Es lo que se acordó el 09/12 para empezar; si el
-- estudio necesita que no se mezclen días, va aparte.
--
-- Ejecutar completo en el SQL Editor del dashboard de Supabase.
-- REQUIERE la 0048, la 0079, la 0082, la 0083 y la 0086.
-- ============================================================

begin;

set local lock_timeout = '5s';

-- ------------------------------------------------------------
-- 0. EL CHEQUEO ANTES DE PISAR NADA
--
-- `cobrar_cuota` y `promociones_para` se reescriben enteras a partir de
-- su última definición: la de la 0086 y la de la 0083. Si alguien las
-- redefinió después —en otra migración o a mano—, pegar esta copia
-- deshace ese arreglo sin avisar. Se compara la huella del código, como
-- en la 0086: el md5 del cuerpo sin comentarios y con los espacios
-- juntados. Tiene que ser la de antes (primera vez) o la de ésta (si se
-- vuelve a correr).
--
-- Para mirarlo antes de correr nada, en el SQL Editor (sólo lee):
--
--   select p.oid::regprocedure,
--          md5(btrim(regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '\s+', ' ', 'g')))
--     from pg_proc p
--    where p.oid in ('public.cobrar_cuota(uuid, text, text)'::regprocedure,
--                    'public.promociones_para(uuid)'::regprocedure);
-- ------------------------------------------------------------

create temp table huellas_0098 (
  firma  text primary key,
  origen text not null,
  antes  text not null,
  esta   text not null
) on commit drop;
insert into huellas_0098 values
  ('public.cobrar_cuota(uuid, text, text)', '0086', '81933ab1c0ed676e9dc497af5c2ee340', 'abd89f255bb8f3216c9e9375b87362ed'),
  ('public.promociones_para(uuid)',         '0083', '82d49aa9cc203b1dacdf048369c25d27', 'ed7330b10908fcc281fa4027c1200dfa');

do $guarda$
declare
  h      record;
  v_viva text;
begin
  if to_regclass('public.promociones') is null
     or to_regprocedure('public.precio_de_cobro(numeric, numeric, text, numeric, text)') is null then
    raise exception 'Falta la tabla promociones o precio_de_cobro(). Revisar si corrieron la 0079 y la 0086.';
  end if;

  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'payments'
                    and column_name = 'promocion_ofrecida_id') then
    raise exception 'Falta payments.promocion_ofrecida_id. Revisar si corrió la 0086.';
  end if;

  if to_regclass('public.fixed_slots') is null
     or to_regprocedure('public.plan_de_los_fijos(uuid)') is null then
    raise exception 'Falta fixed_slots o plan_de_los_fijos(). Revisar si corrieron la 0048 y la 0082.';
  end if;

  if to_regprocedure('public.membresia_para(uuid, date)') is null
     or to_regprocedure('public.inicio_de_clase(uuid, date)') is null
     or to_regprocedure('public.texto_de_la_clase(uuid, date)') is null then
    raise exception 'Falta membresia_para(), inicio_de_clase() o texto_de_la_clase(). Revisar la 0036, la 0038 y la 0052.';
  end if;

  for h in select * from pg_temp.huellas_0098 loop
    select md5(btrim(regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '\s+', ' ', 'g')))
      into v_viva
      from pg_proc p
     where p.oid = to_regprocedure(h.firma);

    if v_viva is distinct from h.antes and v_viva is distinct from h.esta then
      raise exception
        '% no es la versión de la % ni la de la 0098 (su huella es %): la redefinió otra migración o se tocó a mano. Copiá esa versión acá antes de correr ésta.',
        h.firma, h.origen, v_viva;
    end if;
  end loop;
end
$guarda$;

-- ------------------------------------------------------------
-- 1. Las dos condiciones nuevas de la promo
--
-- Arreglos y no tablas aparte, como `planes` (0079): son listas cortas
-- que se editan junto con la promo y se leen enteras.
--
-- `clases` apunta a la clase de la grilla y no a un día y hora sueltos,
-- igual que el turno fijo (0048): si el estudio corre la clase de las 16
-- a las 16:30, la promo la sigue.
-- ------------------------------------------------------------

alter table public.promociones
  add column if not exists clases uuid[] not null default '{}',
  add column if not exists medios text[] not null default '{}';

comment on column public.promociones.clases is
  'Vacío = cualquier clase. Con clases, la membresía cobrada con esta promo sirve sólo para ellas: la clienta no reserva otras desde la app (0098).';
comment on column public.promociones.medios is
  'Vacío = cualquier medio. Con medios (payment_methods.code), la promo sólo se aplica cobrando con uno de ellos (0098).';

alter table public.promociones
  drop constraint if exists promociones_clases_con_codigo;
alter table public.promociones
  add constraint promociones_clases_con_codigo
  check (cardinality(clases) = 0 or codigo is not null);

-- ------------------------------------------------------------
-- 2. Qué promo con horarios ata a una membresía
--
-- La que se aplicó en un cobro vivo de esa membresía. Con más de una —un
-- período con dos cuotas, cada una con su promo— manda la del último
-- cobro. `payments.membership_id` es la membresía que cobra la cuota, y
-- en una renovación la llena el propio cobro al crear el período (0041),
-- así que esto también cubre las renovaciones.
--
-- Interna: la usan los triggers y las funciones de abajo.
-- ------------------------------------------------------------

create or replace function public.promo_de_la_membresia(p_membership uuid)
returns table (promocion_id uuid, nombre text, clases uuid[])
language sql stable security definer set search_path = ''
as $$
  select pr.id, pr.nombre, pr.clases
    from public.payments p
    join public.promociones pr on pr.id = p.promocion_id
   where p.membership_id = p_membership
     and p.status = 'pagado'
     and cardinality(pr.clases) > 0
   order by p.paid_at desc nulls last
   limit 1
$$;

revoke all on function public.promo_de_la_membresia(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 3. Lo que una membresía con promo tiene fuera de sus horarios
--
-- Lo que todavía no empezó y no está en la lista de la promo:
--
--   · las reservas que esa membresía paga, y las de lista de espera
--     (o con un lugar ofrecido) en días que esa membresía cubre. Las de
--     espera no tienen membresía hasta que toman el lugar, así que se
--     les pregunta a `membresia_para`, que es lo que les va a cobrar.
--   · los horarios fijos activos. Un fijo no es de una membresía sino de
--     la clienta (0048), y mientras esté activo el portal la anota en esa
--     clase todas las semanas.
--
-- Una reserva confirmada SIN membresía es una excepción del mostrador
-- (0046): no la paga la promo y no se cuenta.
-- ------------------------------------------------------------

create or replace function public.fuera_de_la_promo(p_membership uuid)
returns table (tipo text, detalle text)
language sql stable security definer set search_path = ''
as $$
  with m as (
    select m.id, m.student_id, pr.clases
      from public.memberships m
      cross join lateral public.promo_de_la_membresia(m.id) pr
     where m.id = p_membership
  )
  select 'reserva',
         public.texto_de_la_clase(r.class_id, r.date)
           || case when r.status <> 'confirmada' then ' (en lista de espera)' else '' end
    from m
    join public.reservations r on r.student_id = m.student_id
   where r.status in ('confirmada', 'lista de espera', 'ofrecida')
     and not (r.class_id = any (m.clases))
     and public.inicio_de_clase(r.class_id, r.date) > now()
     and coalesce(
           r.membership_id,
           case when r.status <> 'confirmada'
                then public.membresia_para(r.student_id, r.date) end
         ) = m.id
  union all
  select 'turno fijo',
         'el horario fijo de los '
           || (array['lunes', 'martes', 'miércoles', 'jueves',
                     'viernes', 'sábados', 'domingos'])[cs.day_of_week + 1]
           || ' a las ' || to_char(cs.start_time, 'HH24:MI')
    from m
    join public.fixed_slots f on f.student_id = m.student_id and f.estado = 'activo'
    join public.class_sessions cs on cs.id = f.class_id
   where not (f.class_id = any (m.clases))
$$;

revoke all on function public.fuera_de_la_promo(uuid) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 4. La reserva de la clienta, dentro de los horarios
--
-- Un trigger aparte y no un renglón más de `reserva_en_hora` (0038) o de
-- `consumir_clase` (0029): ésas tienen su propio dueño y su propia
-- historia, y reescribirlas enteras por una regla nueva es arriesgar las
-- dos. Se llama `reservations_promo` A PROPÓSITO: los triggers del mismo
-- momento corren en orden alfabético, y éste tiene que correr después de
-- `reservations_consumo`, que es el que le pone la membresía a la
-- reserva y le clava la clase, la fecha y la clienta en un update. Así
-- se mira la membresía que de verdad va a pagar la clase.
--
-- Si el consumo de clases está apagado no hay membresía puesta, y se le
-- pregunta a `membresia_para`, igual que para la lista de espera.
-- ------------------------------------------------------------

create or replace function public.reserva_en_la_promo()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_mem   uuid;
  v_promo record;
begin
  -- Con una rama y no con un `and`: en un INSERT, OLD no existe (0022).
  if tg_op = 'UPDATE' then
    -- Sólo cuando vuelve a tomar un lugar o a la espera: las mismas
    -- transiciones que frena `reserva_en_hora` (0038). Cancelar, marcar
    -- asistencia o tocar una nota no pasan por acá.
    if not (new.status in ('confirmada', 'asistió', 'lista de espera')
            and old.status in ('cancelada', 'lista de espera', 'ofrecida')
            and old.status is distinct from new.status) then
      return new;
    end if;
  elsif new.status not in ('confirmada', 'asistió', 'lista de espera', 'ofrecida') then
    return new;
  end if;

  -- Sin sesión es el SQL Editor (0038). Con las claves del mostrador es
  -- recepción, admin o la profesora marcando asistencia: la excepción la
  -- decide el estudio.
  if auth.uid() is null then
    return new;
  end if;
  if (select public.can('reservas.crear')
           or public.can('reservas.editar')
           or public.can('reservas.asistencia')) then
    return new;
  end if;

  v_mem := coalesce(new.membership_id, public.membresia_para(new.student_id, new.date));
  if v_mem is null then
    return new;   -- sin membresía responde `consumir_clase`, no esto
  end if;

  select * into v_promo from public.promo_de_la_membresia(v_mem);
  if not found or new.class_id = any (v_promo.clases) then
    return new;
  end if;

  raise exception
    'Esa clase no entra en la promo % con la que pagaste tu plan: con esa promo reservás sólo en sus horarios. Para otra clase, consultá en recepción.',
    v_promo.nombre;
end;
$$;

revoke all on function public.reserva_en_la_promo() from public, anon, authenticated;

drop trigger if exists reservations_promo on public.reservations;
create trigger reservations_promo
  before insert or update on public.reservations
  for each row execute function public.reserva_en_la_promo();

-- ------------------------------------------------------------
-- 5. El horario fijo de la clienta, dentro de los horarios
--
-- El fijo lo toma ella con `turno_fijo_propio` (0077). La membresía que
-- se mira es la misma que pone el tope de fijos (0082): la que le paga
-- las semanas de ese horario. Recepción asigna con `turnos.asignar` y no
-- queda frenada, por lo mismo que en las reservas.
-- ------------------------------------------------------------

create or replace function public.fijo_en_la_promo()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_promo record;
begin
  if new.estado <> 'activo' then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.estado = 'activo' and old.class_id = new.class_id then
      return new;
    end if;
  end if;

  if auth.uid() is null or (select public.can('turnos.asignar')) then
    return new;
  end if;

  select * into v_promo
    from public.promo_de_la_membresia(public.plan_de_los_fijos(new.student_id));
  if not found or new.class_id = any (v_promo.clases) then
    return new;
  end if;

  raise exception
    'Ese horario no entra en la promo % con la que pagaste tu plan: como horario fijo podés elegir uno de los de la promo.',
    v_promo.nombre;
end;
$$;

revoke all on function public.fijo_en_la_promo() from public, anon, authenticated;

drop trigger if exists fixed_slots_promo on public.fixed_slots;
create trigger fixed_slots_promo
  before insert or update on public.fixed_slots
  for each row execute function public.fijo_en_la_promo();

-- ------------------------------------------------------------
-- 6. Qué promociones le sirven a una cuota, con sus condiciones
--
-- El cuerpo de la 0083 con dos columnas más, `medios` y `clases`, para
-- que la pantalla de cobro anticipe lo mismo que la base hace cumplir:
-- que el cupón no va con ese medio, o que la promo ata el plan a ciertos
-- horarios. Qué promo aplica no cambia: el medio no se conoce acá —se
-- elige después— y lo filtra `cobrar_cuota`.
--
-- Cambia lo que devuelve, así que hay que borrarla y crearla de nuevo:
-- `create or replace` no deja cambiar las columnas de salida. Nadie la
-- tiene como dependencia —`cobrar_cuota` la llama en plpgsql, que se
-- resuelve al ejecutar—, y el borrado y la creación van en la misma
-- transacción: nadie la ve faltar.
-- ------------------------------------------------------------

drop function if exists public.promociones_para(uuid);

create function public.promociones_para(p_payment uuid)
returns table (
  id uuid, nombre text, tipo text, valor numeric,
  codigo text, usos_restantes int,
  medios text[], clases uuid[]
)
language sql stable security definer set search_path = ''
as $$
  with pago as (
    select p.id, p.student_id, p.amount, p.status, p.promocion_id,
           -- Va como subconsulta con `limit 1` y no como join: `plans.name`
           -- NO es único —el catálogo deja repetir nombres— y un join
           -- duplicaría la fila del pago (0079).
           coalesce(
             m.plan_id,
             (select v.plan_id from public.memberships v where v.id = p.renueva_membresia_id),
             (select pl.id from public.plans pl
               where pl.name = p.concept order by pl.active desc limit 1)
           ) as plan_id
      from public.payments p
      left join public.memberships m on m.id = p.membership_id
     where p.id = p_payment
  ),
  hoy as (select (now() at time zone 'America/Argentina/Buenos_Aires')::date as d),
  heredada as (
    -- Sin código aunque lo haya tenido: ya lo escribió una vez.
    select pr.id, pr.nombre, pr.tipo, pr.valor,
           null::text as codigo, null::int as usos_restantes,
           pr.medios, pr.clases
      from public.promociones pr
      join pago on pago.promocion_id = pr.id
     where pago.status = 'pendiente'
  ),
  vigentes as (
    select pr.id, pr.nombre, pr.tipo, pr.valor, pr.codigo,
           case when pr.usos_max is null then null
                else greatest(0, pr.usos_max - (
                  select count(*)::int from public.payments q
                   where q.promocion_id = pr.id and q.status = 'pagado')) end as usos_restantes,
           pr.medios, pr.clases
      from public.promociones pr, pago, hoy
     where pr.active and pr.rige
       and pr.id not in (select h.id from heredada h)
       -- La ventana, medida contra el día del cobro.
       and (
         pr.ventana = 'siempre'
         or (pr.ventana = 'fechas'   and hoy.d between pr.desde and pr.hasta)
         or (pr.ventana = 'dias_mes' and extract(day from hoy.d) between pr.dia_desde and pr.dia_hasta)
       )
       -- El plan, si la promo se limitó a algunos.
       and (cardinality(pr.planes) = 0 or pago.plan_id = any(pr.planes))
       -- El tope total.
       and (pr.usos_max is null or (
         select count(*) from public.payments q
          where q.promocion_id = pr.id and q.status = 'pagado') < pr.usos_max)
       -- El tope por clienta.
       and (pr.usos_por_cliente is null or (
         select count(*) from public.payments q
          where q.promocion_id = pr.id and q.status = 'pagado'
            and q.student_id = pago.student_id) < pr.usos_por_cliente)
  )
  select t.id, t.nombre, t.tipo, t.valor, t.codigo, t.usos_restantes, t.medios, t.clases
    from (select * from heredada union all select * from vigentes) t, pago
   -- La que más descuenta primero: si hay dos automáticas, se ofrece la
   -- mejor para la clienta.
   order by case when t.tipo = 'porcentaje' then pago.amount * t.valor / 100 else t.valor end desc
$$;

revoke all on function public.promociones_para(uuid) from public, anon;
grant execute on function public.promociones_para(uuid) to authenticated;

-- ------------------------------------------------------------
-- 7. El cobro
--
-- El cuerpo de la 0086 con tres cosas nuevas, y nada más:
--
--   · un cupón escrito con un medio que la promo no acepta se rechaza,
--     con un texto que dice con cuál sí;
--   · la automática que no acepta el medio no se prueba (`with
--     ordinality` conserva el orden de `promociones_para`, que es el de
--     la que más descuenta);
--   · si la promo que se aplicó tiene horarios y la clienta ya tiene
--     reservas o un fijo fuera de ellos, el cobro se cae entero, con la
--     lista. Se mira DESPUÉS del update: en una renovación la membresía
--     la crea el propio cobro (0041), y recién ahí se sabe qué período
--     paga.
-- ------------------------------------------------------------

create or replace function public.cobrar_cuota(
  p_payment uuid,
  p_method  text,
  p_codigo  text default null
)
returns table (comprobante bigint, cobrado numeric, lista numeric, promo text)
language plpgsql security definer set search_path = ''
as $$
declare
  v_pago      record;
  v_cand      record;
  v_cuenta    record;
  v_ajuste    numeric;
  v_bruto     numeric;
  v_redondeo  text;
  v_final     numeric;
  v_descuento numeric;
  v_promo_id  uuid;
  v_promo_nom text;
  v_ofrecida  uuid;
  v_mem       uuid;
  v_fuera     text;
begin
  if not public.can('pagos.registrar') then
    raise exception 'No tenés permiso para cobrar.';
  end if;

  select * into v_pago from public.payments where id = p_payment for update;
  if not found then
    raise exception 'Esa cuota no existe.';
  end if;
  if v_pago.status = 'pagado' then
    raise exception 'Esa cuota ya está cobrada (comprobante %).',
      coalesce(v_pago.receipt_number::text, 's/n');
  end if;
  if v_pago.status = 'anulado' then
    raise exception 'Esa cuota está anulada: no se puede cobrar.';
  end if;

  -- El precio de lista es lo que la cuota decía antes de tocarla.
  v_bruto := v_pago.amount;

  -- El ajuste del medio se lee siempre, haya promo o no (0086).
  select pm.ajuste_pct into v_ajuste
    from public.payment_methods pm where pm.code = p_method;
  v_ajuste := coalesce(v_ajuste, 0);

  -- El mismo redondeo de siempre, con el mismo parámetro. Lo aplica
  -- `precio_de_cobro`, una sola vez y al final.
  v_redondeo := coalesce(nullif(public.param('price_rounding', 'cincuenta'), ''), 'cincuenta');

  -- Sin promo, el medio solo: es lo que se cobra si ninguna gana.
  select pc.cobrado, pc.descuento into v_final, v_descuento
    from public.precio_de_cobro(v_bruto, v_ajuste, null, null, v_redondeo) pc;

  if p_codigo is not null and btrim(p_codigo) <> '' then
    -- Con cupón: tiene que existir Y servirle a esta cuota. Los dos
    -- rechazos van separados porque significan cosas distintas para quien
    -- está en el mostrador con la persona enfrente.
    if not exists (select 1 from public.promociones
                    where upper(codigo) = upper(btrim(p_codigo))) then
      raise exception 'No existe ninguna promoción con el código %.', upper(btrim(p_codigo));
    end if;
    select pp.id, pp.nombre, pp.tipo, pp.valor, pp.medios into v_cand
      from public.promociones_para(p_payment) pp
     where upper(pp.codigo) = upper(btrim(p_codigo));
    if not found then
      raise exception 'El código % no se puede usar en esta cuota: puede estar vencido, agotado o ser de otro plan.',
        upper(btrim(p_codigo));
    end if;

    -- El medio, si la promo lo pide (0098). Rechaza en vez de cobrar sin
    -- la promo: quien trajo el cupón lo trajo para usarlo, y cobrarle el
    -- precio entero en silencio es peor que decirle con qué medio vale.
    if cardinality(v_cand.medios) > 0 and not (p_method = any (v_cand.medios)) then
      raise exception 'El código % vale sólo pagando con %.',
        upper(btrim(p_codigo)),
        coalesce((select string_agg(lower(pm.name), ' o ' order by pm.sort_order)
                    from public.payment_methods pm where pm.code = any (v_cand.medios)),
                 array_to_string(v_cand.medios, ' o '));
    end if;

    -- El cupón se prueba primero: es el que pidió quien lo trajo (0079).
    v_ofrecida := v_cand.id;
    select * into v_cuenta
      from public.precio_de_cobro(v_bruto, v_ajuste, v_cand.tipo, v_cand.valor, v_redondeo);
    if v_cuenta.aplica_promo then
      v_final     := v_cuenta.cobrado;
      v_descuento := v_cuenta.descuento;
      v_promo_id  := v_cand.id;
      v_promo_nom := v_cand.nombre;
    end if;
  end if;

  -- La mejor automática que acepte este medio: sin cupón, o con un cupón
  -- que no le ganó al medio (0086). Las que tienen código quedan afuera:
  -- un cupón no se aplica solo.
  if v_promo_id is null then
    select pp.id, pp.nombre, pp.tipo, pp.valor into v_cand
      from public.promociones_para(p_payment)
           with ordinality as pp(id, nombre, tipo, valor, codigo, usos_restantes, medios, clases, n)
     where pp.codigo is null
       and (cardinality(pp.medios) = 0 or p_method = any (pp.medios))
     order by pp.n
     limit 1;
    if found then
      v_ofrecida := coalesce(v_ofrecida, v_cand.id);
      select * into v_cuenta
        from public.precio_de_cobro(v_bruto, v_ajuste, v_cand.tipo, v_cand.valor, v_redondeo);
      if v_cuenta.aplica_promo then
        v_final     := v_cuenta.cobrado;
        v_descuento := v_cuenta.descuento;
        v_promo_id  := v_cand.id;
        v_promo_nom := v_cand.nombre;
      end if;
    end if;
  end if;

  -- Si ninguna promo ganó, el cobro sale sin ella: no queda nombrada ni
  -- le gasta el uso. La que le correspondía queda anotada aparte (0086).
  update public.payments
     set status = 'pagado',
         method = p_method,
         paid_at = now(),
         amount = v_final,
         precio_lista = v_bruto,
         promocion_id = v_promo_id,
         promocion_ofrecida_id = case when v_promo_id is null then v_ofrecida end,
         descuento = v_descuento
   where id = p_payment
  returning receipt_number into comprobante;

  -- Los horarios de la promo (0098). Después del update, que es cuando
  -- la cuota ya cuenta como cobrada con la promo y, si era una
  -- renovación, ya tiene su período.
  if v_promo_id is not null then
    select p.membership_id into v_mem from public.payments p where p.id = p_payment;
    if v_mem is not null then
      select string_agg(f.detalle, '; ' order by f.tipo, f.detalle) into v_fuera
        from public.fuera_de_la_promo(v_mem) f;
      if v_fuera is not null then
        raise exception
          'La promo % es sólo para sus horarios, y tiene cosas en otros: %. Cambialas desde la Agenda o la ficha y volvé a cobrar.',
          v_promo_nom, v_fuera;
      end if;
    end if;
  end if;

  cobrado := v_final;
  lista   := v_bruto;
  promo   := v_promo_nom;
  return next;
end;
$$;

revoke all on function public.cobrar_cuota(uuid, text, text) from public, anon;
grant execute on function public.cobrar_cuota(uuid, text, text) to authenticated;

-- ------------------------------------------------------------
-- 8. Para el portal: qué clases le sirven a cada período
--
-- Así el portal no le ofrece reservar lo que la base le va a rechazar.
-- Sólo de sus propias fichas y sólo los períodos que no terminaron. Una
-- función y no la tabla de promociones: el portal necesita el nombre y
-- la lista, no los códigos del resto de las promos.
-- ------------------------------------------------------------

create or replace function public.mis_promos_con_horario()
returns table (membership_id uuid, promocion text, clases uuid[])
language sql stable security definer set search_path = ''
as $$
  select m.id, pr.nombre, pr.clases
    from public.memberships m
    cross join lateral public.promo_de_la_membresia(m.id) pr
   where m.student_id in (select public.my_student_ids())
     and m.end_date >= (now() at time zone 'America/Argentina/Buenos_Aires')::date
$$;

revoke all on function public.mis_promos_con_horario() from public, anon;
grant execute on function public.mis_promos_con_horario() to authenticated;

-- ------------------------------------------------------------
-- 9. Para el estudio: quién tiene algo fuera de su promo
--
-- No es un control de cero filas: lo que carga recepción a propósito
-- aparece acá y está bien que esté. Sirve para dos cosas: mirar, el día
-- que se le ponen horarios a una promo que ya se venía cobrando, qué
-- reservas quedaron de antes; y revisar las excepciones del mes. Sólo
-- desde el SQL Editor.
-- ------------------------------------------------------------

create or replace function public.fuera_de_las_promos()
returns table (cliente text, promocion text, que text, detalle text)
language sql stable security definer set search_path = ''
as $$
  select distinct s.name, pr.nombre, f.tipo, f.detalle
    from public.memberships m
    join public.students s on s.id = m.student_id
    cross join lateral public.promo_de_la_membresia(m.id) pr
    cross join lateral public.fuera_de_la_promo(m.id) f
   where m.status = 'activa'
     and m.end_date >= (now() at time zone 'America/Argentina/Buenos_Aires')::date
   order by 1, 3, 4
$$;

revoke all on function public.fuera_de_las_promos() from public, anon, authenticated;

-- ------------------------------------------------------------
-- 10. Las comprobaciones
-- ------------------------------------------------------------

do $$
declare
  h      record;
  v_viva text;
begin
  for h in select * from pg_temp.huellas_0098 loop
    select md5(btrim(regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '\s+', ' ', 'g')))
      into v_viva
      from pg_proc p
     where p.oid = to_regprocedure(h.firma);
    if v_viva is distinct from h.esta then
      raise exception
        'La huella de % es % y el punto 0 anota %. Si se cambió el código de la función, hay que anotar la nueva ahí.',
        h.firma, v_viva, h.esta;
    end if;
  end loop;

  -- La pantalla le pregunta a esto con qué regla anticipar el monto
  -- (0086), y lo deduce del cuerpo de `cobrar_cuota`.
  if public.regla_del_cobro() is distinct from 'respeta_recargo' then
    raise exception 'regla_del_cobro() dice % y tenía que decir respeta_recargo.', public.regla_del_cobro();
  end if;

  if has_function_privilege('anon', 'public.promociones_para(uuid)', 'execute')
     or has_function_privilege('anon', 'public.cobrar_cuota(uuid, text, text)', 'execute')
     or has_function_privilege('anon', 'public.mis_promos_con_horario()', 'execute')
     or has_function_privilege('authenticated', 'public.promo_de_la_membresia(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.fuera_de_la_promo(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.fuera_de_las_promos()', 'execute') then
    raise exception 'Una función quedó abierta de más.';
  end if;

  if (select count(*) from public.perm_diff()) <> 0 then
    raise exception 'perm_diff no da cero. No se tocó nada.';
  end if;
end
$$;

commit;

select (select count(*) from public.promociones where active) as promos_activas,
       (select count(*) from public.promociones where cardinality(clases) > 0) as con_horarios,
       'horarios y medios en las promos' as que, 'listo' as estado;

-- ============================================================
-- CÓMO SE USA
--
-- Desde Configuración → Promociones: tildar las clases y el medio de
-- pago en la promo. Para ver, después, quién tiene reservas fuera:
--
--   select * from public.fuera_de_las_promos();
--
-- ------------------------------------------------------------
-- VUELTA ATRÁS (no toca políticas)
--
--   begin;
--   drop trigger if exists reservations_promo on public.reservations;
--   drop trigger if exists fixed_slots_promo on public.fixed_slots;
--   drop function if exists public.reserva_en_la_promo();
--   drop function if exists public.fijo_en_la_promo();
--   drop function if exists public.mis_promos_con_horario();
--   drop function if exists public.fuera_de_las_promos();
--   -- y volver a correr el punto 4 de la 0086 (cobrar_cuota) y, después
--   -- de `drop function public.promociones_para(uuid);`, el
--   -- `create or replace function public.promociones_para` de la 0083.
--   drop function if exists public.fuera_de_la_promo(uuid);
--   drop function if exists public.promo_de_la_membresia(uuid);
--   alter table public.promociones drop constraint if exists promociones_clases_con_codigo;
--   alter table public.promociones drop column if exists clases, drop column if exists medios;
--   commit;
--
--   Ojo con el orden: `cobrar_cuota` de la 0098 llama a
--   `fuera_de_la_promo`, así que primero se vuelve a poner la de la 0086
--   y recién después se borran las funciones nuevas.
-- ============================================================
