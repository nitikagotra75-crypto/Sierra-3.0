/**
 * Quick-pick suggestions for the UI. These are NOT templates: each is only a hint sent to the LLM
 * ("use Go with Gin"). "auto" lets the LLM choose; any other free text is accepted by the API too.
 */
const P = (id, label, language, framework) => ({ id, label, language, framework, status: "implemented", databases: [], features: [], notes: "" });
const PRESETS = [
  P("auto", "Let the AI choose", "Any", "Best fit for the requirement"),
  P("node-express", "Node.js + Express", "JavaScript", "Express"),
  P("node-fastify", "Node.js + Fastify", "JavaScript", "Fastify"),
  P("nestjs", "NestJS", "TypeScript", "NestJS"),
  P("python-fastapi", "Python + FastAPI", "Python", "FastAPI"),
  P("python-django", "Python + Django", "Python", "Django"),
  P("python-flask", "Python + Flask", "Python", "Flask"),
  P("go-nethttp", "Go (net/http)", "Go", "net/http"),
  P("go-gin", "Go + Gin", "Go", "Gin"),
  P("java-spring", "Java + Spring Boot", "Java", "Spring Boot"),
  P("csharp-aspnet", ".NET + ASP.NET Core", "C#", "ASP.NET Core"),
  P("rust-axum", "Rust + Axum", "Rust", "Axum"),
  P("php-laravel", "PHP + Laravel", "PHP", "Laravel"),
  P("ruby-rails", "Ruby on Rails", "Ruby", "Rails"),
];
module.exports = { PRESETS };
