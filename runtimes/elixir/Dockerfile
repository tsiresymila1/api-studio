FROM elixir:1.17-otp-27-alpine AS build
WORKDIR /app
COPY runtimes/elixir/mix.exs runtimes/elixir/mix.lock ./
COPY runtimes/elixir/config ./config
COPY runtimes/elixir/lib ./lib
RUN mix local.hex --force && mix local.rebar --force && MIX_ENV=prod mix deps.get && MIX_ENV=prod mix compile

FROM elixir:1.17-otp-27-alpine
WORKDIR /app
COPY --from=build /app/_build /app/_build
COPY --from=build /app/deps /app/deps
COPY --from=build /app/config /app/config
EXPOSE 8789
CMD ["mix", "run", "--no-halt", "-e", "RuntimeElixir.Application.start(:normal, [])"]
