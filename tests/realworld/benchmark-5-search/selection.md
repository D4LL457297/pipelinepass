# Benchmark 5 selection log (searches run 2026-12-24; lists in benchmark-5-search/)

The candidate lists are the files beside this one (stars, repository, description; repositories in earlier lists
already removed), each from the search in the README run once, sorted by stars. Each list was walked from the top.

## Django (2)
- django/django: skipped, a framework
- paperless-ngx/paperless-ngx: taken
- getsentry/sentry: taken

## FastAPI (2)
- fastapi/fastapi: skipped, a framework
- headroomlabs-ai/headroom: skipped, a library distributed on PyPI and npm (its proxy is one way to use it)
- Evil0ctal/Douyin_TikTok_Download_API: taken
- Zeyi-Lin/HivisionIDPhotos: taken

## Flask (2)
- Asabeneh/30-Days-Of-Python: skipped, a course
- apache/superset: taken
- plotly/dash: skipped, a framework
- coleifer/peewee: skipped, a library
- simple-login/app: taken

## Express (2)
- expressjs/express: skipped, a framework
- payloadcms/payload: skipped, a framework
- HabitRPG/habitica: taken
- apollographql/apollo-server: skipped, a library
- graphile/crystal: skipped, a monorepo of libraries
- linnovate/mean: taken

How "deploys as one app" was applied, from here on and to the slots above: the repository builds one application
from its root (a root Dockerfile or one root package that is the app), or its README names one folder as the server.
A workspace of separately deployed apps with neither is a collection.

## NestJS (2)
- immich-app/immich: skipped, a collection (server, web, machine-learning, mobile, each deployed on its own; no root build, and the README names no server folder)
- twentyhq/twenty: skipped, a collection (an Nx workspace of server, front end and worker packages; no root build, and the README names no server folder)
- refinedev/refine: skipped, a framework
- amplication/amplication: skipped, a collection (an Nx workspace of several services)
- apitable/apitable: skipped, a collection (Java backend, NestJS room server and web app, deployed separately)
- ghostfolio/ghostfolio: taken (one image from the root Dockerfile)
- bookorbit/bookorbit: taken (one image from the root Dockerfile)

## Next.js (1)
- shadcn-ui/ui: skipped, a component library
- supabase/supabase: skipped, a collection of separately deployed services
- ChatGPTNextWeb/NextChat: taken

## Fastify (1)
- fastify/fastify: skipped, a framework
- chimurai/http-proxy-middleware: skipped, a library
- goldbergyoni/nodejs-testing-best-practices: skipped, a guide
- mercurius-js/mercurius: skipped, a library
- kyantech/Palmr: taken (one image from the root Dockerfile)

## Gin (2)
- gin-gonic/gin: skipped, a framework
- AlistGo/alist: taken
- flipped-aurora/gin-vue-admin: taken (its README names server/ as the server project)

## Echo (1)
- labstack/echo: skipped, a framework
- go-fuego/fuego: skipped, a framework
- Ehco1996/ehco: skipped, a TCP/UDP relay CLI
- swaggo/echo-swagger: skipped, a library (middleware)
- ygelfand/echolocal: skipped, runs on an Amazon Echo device, not a server
- tom-draper/api-analytics: skipped, a collection (self-hosted as several services)
- lw396/ChatCopilot: skipped, a desktop tool (reads WeChat's data on a Mac)
- OldSmokeGun/go-scaffold: taken

## Fiber (1)
- gofiber/fiber: skipped, a framework
- create-go-app/fiber-go-template: taken

## Spring Boot (3)
- macrozheng/mall: skipped, a collection (mall-admin and mall-portal are separate apps)
- spring-projects/spring-boot: skipped, a framework
- conductor-oss/conductor: skipped, a collection (a Gradle build of many modules with no root image, and the README runs it from a published JAR or image, naming no server folder)
- apolloconfig/apollo: skipped, a collection (config, admin and portal services deployed separately)
- elunez/eladmin: taken (its README names eladmin/ as the backend)
- linlinjava/litemall: taken (its README runs the one jar the root build makes, litemall-all)
- langchain4j/langchain4j: skipped, a library
- macrozheng/mall-swarm: skipped, a collection of microservices
- codecentric/spring-boot-admin: skipped, a library
- apereo/cas: skipped, a framework (deployed through an overlay project)
- zfile-dev/zfile: taken

## Quarkus (1)
- redisson/redisson: skipped, a library
- langchain4j/langchain4j: skipped, a library
- apache/camel: skipped, a framework
- Atmosphere/atmosphere: skipped, a library
- tess1o/geopulse: taken (the root Maven build has one application module, backend, beside the frontend)
