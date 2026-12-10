const ALLOWED_ORIGINS = new Set(["https://ptremasov.github.io"]);
const MODEL = "gemini-3.5-flash-lite";
const cors = origin => ({
  "Access-Control-Allow-Origin": origin,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, X-App-Code",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
});
const json = (data,status,origin) => new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8",...cors(origin)}});
export default {
 async fetch(request,env){
  const origin=request.headers.get("Origin")||"";
  if(!ALLOWED_ORIGINS.has(origin))return json({error:"Недопустимый источник запроса."},403,origin);
  if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors(origin)});
  if(request.method!=="POST")return json({error:"Разрешён только POST."},405,origin);
  if(!env.APP_ACCESS_CODE)return json({error:"На сервере не настроен APP_ACCESS_CODE. Добавь его в Cloudflare Secrets."},503,origin);
  if(request.headers.get("X-App-Code")!==env.APP_ACCESS_CODE)return json({error:"Неверный код доступа к ИИ."},401,origin);
  if(!env.GEMINI_API_KEY)return json({error:"На сервере не настроен ключ Gemini."},503,origin);
  let body;try{body=await request.json()}catch{return json({error:"Некорректный JSON запроса."},400,origin)}
  const userRequest=String(body.request||"").trim(),facilities=Array.isArray(body.facilities)?body.facilities.slice(0,600):[];
  if(!userRequest||userRequest.length>5000)return json({error:"Текст поездки должен быть от 1 до 5000 символов."},400,origin);
  if(!facilities.length)return json({error:"Не загружен справочник площадок."},400,origin);
  const catalog=facilities.map(x=>({id:String(x.id||""),name:String(x.name||"").slice(0,160),region:String(x.region||"").slice(0,100),category:String(x.category||"").slice(0,80)}));
  const prompt=`Разбери запрос на русском языке для планировщика служебных поездок. Верни только JSON по схеме.
Текущая дата: ${String(body.today||"").slice(0,10)}.
Запрос сотрудника: ${userRequest}
Справочник площадок (используй только точные id, не выдумывай объекты):
${JSON.stringify(catalog)}
Правила: сопоставляй названия только с этим справочником; facility_ids должны содержать только существующие id. Сохраняй явно заданный порядок и любое явно заданное распределение по дням. ВАЖНО: если пользователь указал длительность поездки в N дней и перечислил площадки общим списком без распределения по дням, создай ровно N дней и распредели площадки по всем дням в исходном порядке, примерно равномерно; не помещай все площадки в первый день и не оставляй дни пустыми, если пользователь явно не указал свободный день. Если есть стартовый офис или обязательная точка с заданным временем, поставь её в соответствующий день и учитывай при распределении. Не меняй порядок объектов ради выдуманной оптимизации маршрута. Если пользователь явно распределил объекты по дням, строго сохрани это распределение. Если длительность указана, но дат нет, задай вопрос о дате начала; если дата не указана или неоднозначна, не выдумывай её. Относительные даты считай от текущей даты. Не рассчитывай расстояния, дорожное время, цены и наличие гостиниц, а также биобезопасность. Не утверждай, что посещение разрешено. Распознай hotel_city как город ночёвки, hotel_budget_rub как бюджет за ночь или null, first_arrival_time как целевое время прибытия на первую площадку, start_time как время выезда только если оно прямо задано. Не придумывай отсутствующие значения. Время HH:MM, даты YYYY-MM-DD. summary кратко описывает понятый запрос.`;
  const schema={type:"OBJECT",properties:{
   summary:{type:"STRING"},start_city:{type:"STRING",nullable:true},start_time:{type:"STRING",nullable:true},first_arrival_time:{type:"STRING",nullable:true},
   return_deadline:{type:"STRING",nullable:true},overnight_city:{type:"STRING",nullable:true},hotel_city:{type:"STRING",nullable:true},hotel_budget_rub:{type:"NUMBER",nullable:true},
   days:{type:"ARRAY",items:{type:"OBJECT",properties:{date:{type:"STRING"},facility_ids:{type:"ARRAY",items:{type:"STRING"}}},required:["date","facility_ids"]}},
   questions:{type:"ARRAY",items:{type:"STRING"}}
  },required:["summary","days","questions"]};
  let upstream;try{upstream=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+MODEL+":generateContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":env.GEMINI_API_KEY},body:JSON.stringify({contents:[{role:"user",parts:[{text:prompt}]}],generationConfig:{temperature:0.1,responseMimeType:"application/json",responseSchema:schema}})})}catch{return json({error:"Не удалось связаться с Gemini API."},502,origin)}
  const result=await upstream.json().catch(()=>({}));
  if(!upstream.ok)return json({error:result?.error?.message||"Gemini API вернул ошибку."},upstream.status===429?429:502,origin);
  const answer=result?.candidates?.[0]?.content?.parts?.map(p=>p.text||"").join("")||"";
  let plan;try{plan=JSON.parse(answer)}catch{return json({error:"ИИ вернул ответ в неверном формате. Повтори запрос."},502,origin)}
  const allowed=new Set(catalog.map(x=>x.id));
  if(Array.isArray(plan.days))plan.days=plan.days.map(d=>({date:String(d.date||""),facility_ids:Array.isArray(d.facility_ids)?d.facility_ids.map(String).filter(id=>allowed.has(id)):[]}));
  return json({plan},200,origin);
 }
};