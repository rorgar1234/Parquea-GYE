const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = __dirname;
const PRIMARY_ADMIN_EMAIL = 'rogers1234800@gmail.com';
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
}

// Prototipo sin base de datos. Todo se borra al detener o reiniciar este proceso.
const spaces = [
  {id:1,name:'Parqueo Las Peñas',area:'Centro',address:'Calle Numa Pompilio Llona, Las Peñas',price:1.5,unit:'hora',rating:4.9,reviews:128,capacity:['Auto','SUV'],features:['Cubierto','Cámaras','24 horas'],tag:'Muy solicitado'},
  {id:2,name:'Espacio Urdesa Central',area:'Urdesa',address:'Av. Víctor Emilio Estrada, Urdesa',price:1.25,unit:'hora',rating:4.8,reviews:86,capacity:['Auto','Moto'],features:['Vigilancia','Iluminado','Fácil acceso'],tag:'Buena ubicación'},
  {id:3,name:'Parking Kennedy Norte',area:'Kennedy',address:'Av. Francisco de Orellana, Kennedy',price:2,unit:'hora',rating:4.9,reviews:204,capacity:['Auto','SUV'],features:['Cubierto','Cámaras','Acceso controlado'],tag:'Más reservado'},
  {id:4,name:'Parqueo Plaza Samborondón',area:'Samborondón',address:'Av. Samborondón, km 2.5',price:1.75,unit:'hora',rating:4.7,reviews:73,capacity:['Auto','SUV'],features:['Cubierto','Vigilancia','Espacioso'],tag:'Espacio amplio'},
  {id:5,name:'Garaje Alborada',area:'Alborada',address:'Av. Rodolfo Baquerizo Nazur, Alborada',price:1,unit:'hora',rating:4.6,reviews:51,capacity:['Auto','Moto'],features:['Económico','Iluminado','Seguro'],tag:'Mejor precio'},
  {id:6,name:'Parqueo Centro Malecón',area:'Centro',address:'Calle Panamá y Av. 9 de Octubre',price:1.5,unit:'hora',rating:4.8,reviews:162,capacity:['Auto','Moto','SUV'],features:['Cerca del Malecón','Cámaras','Cubierto'],tag:'Cerca del Malecón'}
];
const users = [];
const reservations = [];
const sessions = new Map();
const passwordResets = new Map();
let nextUserId = 1;
const scrypt = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const hashToken = token => crypto.createHash('sha256').update(token).digest('hex');
function currentUser(req) {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  let token = bearer?.[1];
  if (!token) {
    const cookie = (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith('parquea_session='));
    try { token = cookie ? decodeURIComponent(cookie.slice('parquea_session='.length)) : null; } catch { token = null; }
  }
  const session = token ? sessions.get(hashToken(token)) : null;
  return session && session.expiresAt > Date.now() ? users.find(person => person.id === session.userId) || null : null;
}
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(hashToken(token), {userId,expiresAt:Date.now()+1000*60*60*24*14});
  return token;
}
function publicUser(user) { return {id:user.id,username:user.username,name:user.name,email:user.email,phone:null,role:user.role,whatsappOptIn:false}; }
function userReservations(userId) { return reservations.filter(item=>item.userId===userId).sort((a,b)=>b.createdAt-a.createdAt); }
function readBody(req,res,callback) {
  let body='';
  req.on('data',chunk=>{body+=chunk;if(body.length>10000)req.destroy();});
  req.on('end',()=>{try{Promise.resolve(callback(JSON.parse(body))).catch(()=>{if(!res.headersSent)sendJson(res,500,{error:'Ocurrió un error interno.'});});}catch{callback(null);}});
}
function sendJson(res,status,value){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));}
function escapeHtml(value){return String(value).replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));}
let emailHeroImageBase64;
function getEmailHeroAttachment(){try{emailHeroImageBase64??=fs.readFileSync(path.join(root,'assets','parquea-email-banner.png')).toString('base64');return{filename:'parquea-gye-banner.png',content:emailHeroImageBase64,content_type:'image/png',content_id:'parquea-gye-hero'};}catch{return null;}}
function emailHeroMarkup(alt){return `<div style="background:#173e2c;line-height:0"><img src="cid:parquea-gye-hero" width="560" alt="${escapeHtml(alt)}" style="display:block;width:100%;max-width:560px;height:auto;border:0"></div>`;}
async function sendEmail(user,subject,html){
  if(!process.env.RESEND_API_KEY||!process.env.RESEND_FROM)return'Pendiente de configurar';
  const image=getEmailHeroAttachment();
  try{
    const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({from:process.env.RESEND_FROM,to:[user.email],subject,html,attachments:image?[image]:[]})});
    if(response.ok)return'Enviado';
    const detail=await response.text();console.warn(`Resend rechazó el correo (${response.status}): ${detail.slice(0,400)}`);
    return response.status===403?'Remitente no verificado':'Error al enviar';
  }catch(error){console.warn('No se pudo conectar con Resend:',error.message);return'Error al conectar';}
}
async function sendRegistrationEmail(user){
  const name=escapeHtml(user.name),image=getEmailHeroAttachment();
  const content=`<div style="font-family:Arial,sans-serif;color:#20352a;max-width:560px;margin:24px auto;border:1px solid #e4ebe3;border-radius:18px;overflow:hidden"><div style="background:#f4f7f2;padding:21px 25px"><b style="font-size:20px;color:#17211d">parquea<span style="color:#1d654b">gye</span></b><span style="float:right;color:#718078;font-size:11px">GUAYAQUIL · ECUADOR</span></div>${image?emailHeroMarkup('Ilustración de un auto en Guayaquil al atardecer'):''}<div style="padding:28px"><p style="font-size:11px;letter-spacing:1.4px;color:#1d654b;font-weight:700">BIENVENIDO A PARQUEA-GYE</p><h1 style="font-size:26px">¡Registro exitoso, ${name}!</h1><p style="font-size:14px;line-height:1.7">Tu cuenta está lista. Ya puedes explorar parqueos y gestionar tus reservas.</p><p style="color:#718078;font-size:12px">Tu ciudad, un parqueo más cerca.</p></div></div>`;
  return sendEmail(user,'¡Registro exitoso en Parquea-GYE! Tu ciudad, un parqueo más cerca',content);
}
async function sendReservationEmail(user,booking,cancelled=false){
  const image=getEmailHeroAttachment(),name=escapeHtml(user.name),space=escapeHtml(booking.space),address=escapeHtml(booking.address),date=escapeHtml(booking.date),time=escapeHtml(booking.time),id=escapeHtml(booking.id);
  const heading=cancelled?'CANCELACIÓN DE RESERVA':'RESERVA REGISTRADA';
  const details=`<b>${space}</b><p>${address}, Guayaquil</p><p>${date} · ${time} · ${booking.hours} hora(s)</p>${cancelled?'':`<p>Vehículo: ${escapeHtml(booking.vehicle)}</p><p><b>Total estimado: $${Number(booking.total).toFixed(2)}</b></p>`}<p>Código de reserva: ${id}</p>`;
  const title=cancelled?'Reserva cancelada':'Hola '+name;
  const content=`<div style="font-family:Arial,sans-serif;color:#20352a;max-width:560px;margin:24px auto;border:1px solid #e4ebe3;border-radius:16px;overflow:hidden"><div style="background:#f4f7f2;padding:20px 24px"><b style="font-size:19px;color:#17211d">parquea<span style="color:#1d654b">gye</span></b></div>${image?emailHeroMarkup('Auto y ciudad de Guayaquil, ilustración de Parquea GYE'):''}<div style="padding:24px"><p style="font-size:11px;letter-spacing:1px;color:#1d654b;font-weight:700">${heading}</p><h1 style="font-size:24px">${title}</h1><p>${cancelled?'Confirmamos la cancelación de tu reserva:':'Recibimos tu solicitud de parqueo. Aquí tienes los detalles:'}</p><div style="background:#f1f5ef;padding:18px;border-radius:10px">${details}</div></div></div>`;
  return sendEmail(user,cancelled?`Cancelación de reserva ${booking.id} - Parquea GYE`:`Tu reserva ${booking.id} en Parquea GYE`,content);
}
async function sendPasswordResetEmail(user,resetToken){
  const name=escapeHtml(user.name),link=`http://localhost:3000/restablecer.html?token=${encodeURIComponent(resetToken)}`;
  const html=`<div style="font-family:Arial,sans-serif;color:#20352a;max-width:560px;margin:24px auto;border:1px solid #e4ebe3;border-radius:18px;overflow:hidden"><div style="background:#f4f7f2;padding:21px 25px"><b style="font-size:20px;color:#17211d">parquea<span style="color:#1d654b">gye</span></b></div><div style="padding:28px"><p style="color:#1d654b;font-weight:bold">RECUPERACIÓN DE CUENTA</p><h1>Hola ${name}, creemos una nueva clave.</h1><p>Usa este botón para elegir una contraseña nueva. El enlace vence en 30 minutos.</p><p style="margin:25px 0"><a href="${link}" style="display:inline-block;padding:14px 22px;border-radius:9px;background:#1d654b;color:#fff;text-decoration:none;font-weight:700">Restablecer contraseña</a></p><p style="color:#718078;font-size:12px">Si no solicitaste el cambio, ignora este mensaje.</p></div></div>`;
  return sendEmail(user,'Restablece tu contraseña de Parquea-GYE',html);
}
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.webp':'image/webp'};
const server=http.createServer(async(req,res)=>{
  let pathname;try{pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);}catch{sendJson(res,400,{error:'Ruta inválida.'});return;}
  res.setHeader('Cache-Control','no-store');
  if(pathname.startsWith('/api/')){
    if(req.method==='GET'&&pathname==='/api/me'){sendJson(res,200,currentUser(req)?publicUser(currentUser(req)):null);return;}
    if(req.method==='POST'&&pathname==='/api/register'){
      readBody(req,res,async input=>{
        if(!input||typeof input.name!=='string'||input.name.trim().length<2||typeof input.username!=='string'||!/^[A-Za-z0-9]{3,20}$/.test(input.username)||typeof input.password!=='string'||input.password.length<8){sendJson(res,400,{error:'Usa un usuario de 3 a 20 letras o números y una contraseña de al menos 8 caracteres.'});return;}
        if(!/^[\p{L}\p{M}]+(?:[ '\u2019-][\p{L}\p{M}]+)*$/u.test(input.name.trim())){sendJson(res,400,{error:'Escribe tu nombre usando letras, espacios o guiones.'});return;}
        const email=typeof input.email==='string'?input.email.trim().toLowerCase():'';
        if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){sendJson(res,400,{error:'Escribe un correo electrónico válido.'});return;}
        if(users.some(person=>person.email===email)){sendJson(res,409,{error:'Ya existe una cuenta con ese correo.'});return;}
        const salt=crypto.randomBytes(16).toString('hex');
        const user={id:nextUserId++,username:input.username,name:input.name.trim(),email,role:email===PRIMARY_ADMIN_EMAIL?'admin':'cliente',passwordSalt:salt,passwordHash:scrypt(input.password,salt)};
        users.push(user);const registrationEmailStatus=await sendRegistrationEmail(user);
        sendJson(res,201,{...publicUser(user),sessionToken:createSession(user.id),registrationEmailStatus});
      });return;
    }
    if(req.method==='POST'&&pathname==='/api/login'){
      readBody(req,res,input=>{
        if(!input||typeof input.contact!=='string'||typeof input.password!=='string'){sendJson(res,400,{error:'Escribe tu correo o usuario y contraseña.'});return;}
        const contact=input.contact.includes('@')?input.contact.trim().toLowerCase():input.contact.trim();
        const matches=users.filter(person=>(person.username.toLowerCase()===contact.toLowerCase()||person.email===contact)&&scrypt(input.password,person.passwordSalt)===person.passwordHash);
        if(!matches.length){sendJson(res,401,{error:'El correo/usuario o la contraseña no coinciden.'});return;}
        if(matches.length>1){sendJson(res,409,{error:'Hay varias cuentas con ese usuario. Inicia sesión con tu correo electrónico.'});return;}
        sendJson(res,200,{...publicUser(matches[0]),sessionToken:createSession(matches[0].id)});
      });return;
    }
    if(req.method==='POST'&&pathname==='/api/logout'){
      const bearer=/^Bearer\s+(.+)$/i.exec(req.headers.authorization||'');if(bearer)sessions.delete(hashToken(bearer[1]));sendJson(res,200,{ok:true});return;
    }
    if(req.method==='POST'&&pathname==='/api/password-reset/request'){
      readBody(req,res,async input=>{
        const email=typeof input?.email==='string'?input.email.trim().toLowerCase():'';
        if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){sendJson(res,400,{error:'Escribe un correo electrónico válido.'});return;}
        const user=users.find(person=>person.email===email),configured=Boolean(process.env.RESEND_API_KEY&&process.env.RESEND_FROM);
        if(user&&configured){const token=crypto.randomBytes(32).toString('base64url');passwordResets.set(hashToken(token),{userId:user.id,expiresAt:Date.now()+30*60*1000});const status=await sendPasswordResetEmail(user,token);if(status!=='Enviado')passwordResets.delete(hashToken(token));}
        sendJson(res,200,{ok:true,configured});
      });return;
    }
    if(req.method==='GET'&&pathname==='/api/password-reset/validate'){
      const token=new URL(req.url,'http://localhost').searchParams.get('token')||'',reset=token?passwordResets.get(hashToken(token)):null;sendJson(res,200,{valid:Boolean(reset&&reset.expiresAt>Date.now())});return;
    }
    if(req.method==='POST'&&pathname==='/api/password-reset/complete'){
      readBody(req,res,input=>{
        const token=typeof input?.token==='string'?input.token:'',password=typeof input?.password==='string'?input.password:'';
        if(password.length<8){sendJson(res,400,{error:'La contraseña debe tener al menos 8 caracteres.'});return;}
        const key=hashToken(token),reset=token?passwordResets.get(key):null;
        if(!reset||reset.expiresAt<=Date.now()){sendJson(res,400,{error:'El enlace venció o ya fue utilizado. Solicita uno nuevo.'});return;}
        const user=users.find(person=>person.id===reset.userId);if(!user){passwordResets.delete(key);sendJson(res,400,{error:'La cuenta ya no está disponible. Regístrate de nuevo.'});return;}
        user.passwordSalt=crypto.randomBytes(16).toString('hex');user.passwordHash=scrypt(password,user.passwordSalt);
        for(const[tokenHash,session]of sessions)if(session.userId===user.id)sessions.delete(tokenHash);
        passwordResets.delete(key);sendJson(res,200,{ok:true});
      });return;
    }
    const user=currentUser(req);
    if(req.method==='GET'&&pathname==='/api/spaces'){sendJson(res,200,spaces);return;}
    if(pathname==='/api/reservations'&&req.method==='GET'){
      if(!user){sendJson(res,401,{error:'Inicia sesión para continuar.'});return;}
      if(user.role==='moderador'){sendJson(res,403,{error:'La cuenta moderadora solo puede revisar el panel de reservas.'});return;}
      sendJson(res,200,userReservations(user.id));return;
    }
    if(pathname==='/api/reservations'&&req.method==='POST'){
      if(!user){sendJson(res,401,{error:'Inicia sesión para continuar.'});return;}
      if(user.role==='moderador'){sendJson(res,403,{error:'La cuenta moderadora solo puede revisar el panel de reservas.'});return;}
      readBody(req,res,async input=>{
        const space=spaces.find(item=>item.id===Number(input?.spaceId));
        if(!space||!/^\d{4}-\d{2}-\d{2}$/.test(input.date)||!/^\d{2}:\d{2}$/.test(input.time)||!Number.isInteger(input.hours)||input.hours<1||input.hours>24||!space.capacity.includes(input.vehicle)){sendJson(res,400,{error:'Datos de reserva inválidos.'});return;}
        const id=`GYE-${Date.now().toString().slice(-6)}-${Math.floor(Math.random()*90+10)}`;
        const booking={id,spaceId:space.id,userId:user.id,space:space.name,address:space.address,date:input.date,time:input.time,hours:input.hours,vehicle:input.vehicle,total:Number((space.price*input.hours).toFixed(2)),status:'Pendiente de pago',emailStatus:'Pendiente de configurar',createdAt:Date.now()};
        reservations.push(booking);booking.emailStatus=await sendReservationEmail(user,booking);sendJson(res,201,booking);
      });return;
    }
    const cancelMatch=pathname.match(/^\/api\/reservations\/([A-Za-z0-9-]+)$/);
    if(req.method==='DELETE'&&cancelMatch){
      if(!user){sendJson(res,401,{error:'Inicia sesión para continuar.'});return;}
      const booking=reservations.find(item=>item.id===cancelMatch[1]&&item.userId===user.id&&item.status!=='Cancelada');
      if(!booking){sendJson(res,404,{error:'No encontramos una reserva activa con ese código.'});return;}
      booking.status='Cancelada';booking.cancellationEmailStatus=await sendReservationEmail(user,booking,true);sendJson(res,200,booking);return;
    }
    if(req.method==='GET'&&pathname==='/api/staff/dashboard'){
      if(!user||!['admin','moderador'].includes(user.role)){sendJson(res,user?403:401,{error:'Este panel es solo para el equipo de Parquea-GYE.'});return;}
      const all=reservations.map(booking=>{const customer=users.find(person=>person.id===booking.userId);return{...booking,customerName:customer?.name||'Cliente',customerEmail:customer?.email||''};});
      sendJson(res,200,{summary:{reservations:all.length,active:all.filter(item=>item.status!=='Cancelada').length,cancelled:all.filter(item=>item.status==='Cancelada').length,users:user.role==='admin'?users.length:null,spaces:user.role==='admin'?spaces.length:null},reservations:user.role==='admin'?all:all.map(({customerEmail,...booking})=>booking),spaces:user.role==='admin'?spaces:[],users:user.role==='admin'?users.map(({id,name,email,username,role})=>({id,name,email,username,role,primaryAdmin:email===PRIMARY_ADMIN_EMAIL})):[]});return;
    }
    const editSpaceMatch=pathname.match(/^\/api\/admin\/spaces\/(\d+)$/);
    if(editSpaceMatch&&req.method==='PUT'){
      if(!user||user.role!=='admin'){sendJson(res,user?403:401,{error:'Solo administración puede editar parqueos.'});return;}
      readBody(req,res,input=>{const space=spaces.find(item=>item.id===Number(editSpaceMatch[1]));const name=typeof input?.name==='string'?input.name.trim():'';const area=typeof input?.area==='string'?input.area.trim():'';const address=typeof input?.address==='string'?input.address.trim():'';const price=Number(input?.price);if(!space){sendJson(res,404,{error:'No encontramos ese parqueo.'});return;}if(name.length<3||name.length>80||/[<>]/.test(name)||area.length<2||area.length>40||/[<>]/.test(area)||address.length<5||address.length>160||/[<>]/.test(address)||!Number.isFinite(price)||price<=0||price>1000){sendJson(res,400,{error:'Revisa el nombre, zona, dirección y precio del parqueo.'});return;}Object.assign(space,{name,area,address,price});sendJson(res,200,space);});return;
    }
    const roleMatch=pathname.match(/^\/api\/admin\/users\/(\d+)\/role$/);
    if(roleMatch&&req.method==='PUT'){
      if(!user||user.role!=='admin'){sendJson(res,user?403:401,{error:'Solo administración puede gestionar los roles.'});return;}
      readBody(req,res,input=>{const target=users.find(person=>person.id===Number(roleMatch[1]));if(!target){sendJson(res,404,{error:'No encontramos esa cuenta.'});return;}if(target.email===PRIMARY_ADMIN_EMAIL){sendJson(res,400,{error:'El rol Administrador está reservado para la cuenta principal de Parquea-GYE.'});return;}if(!['moderador','cliente'].includes(input?.role)){sendJson(res,400,{error:'Elige Cliente o Moderador para esta cuenta.'});return;}target.role=input.role;sendJson(res,200,{ok:true});});return;
    }
    sendJson(res,404,{error:'Ruta no encontrada.'});return;
  }
  const requested=pathname==='/'?'index.html':pathname.slice(1);
  const file=path.resolve(root,requested);
  if((!file.startsWith(root+path.sep)&&file!==path.join(root,'index.html'))||path.basename(file)==='.env'||file.startsWith(path.join(root,'data')+path.sep)){res.writeHead(403);res.end('No permitido');return;}
  fs.readFile(file,(error,data)=>{if(error){res.writeHead(404);res.end('No encontrado');return;}res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});res.end(data);});
});
server.listen(3000,'127.0.0.1',()=>console.log('Parquea GYE disponible en http://localhost:3000 (datos solo en memoria)'));
