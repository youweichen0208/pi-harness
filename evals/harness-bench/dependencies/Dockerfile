ARG AGENT=pi-bench:native-v95
FROM public.ecr.aws/docker/library/python:3.12-slim-bookworm@sha256:6dd8b6dab6b3adc7812bab69eca5dbdc1a5cc690ad28306d234ffb4ef8ac9753 AS python
COPY requirements.lock /opt/requirements.lock
RUN python -m pip install --no-cache-dir --no-deps --only-binary=:all: --require-hashes -r /opt/requirements.lock && python -m pip check
FROM node:22.19.0@sha256:afff6d8c97964a438d2e6a9c96509367e45d8bf93f790ad561a1eaea926303d9 AS js
ARG TASK
WORKDIR /deps
COPY $TASK/package*.json ./
RUN npm ci --ignore-scripts --no-fund --no-audit
FROM $AGENT AS python-agent
USER root
COPY --from=python /usr/local/lib/python3.12 /usr/local/lib/python3.12
COPY --from=python /usr/local/lib/libpython3.12.so* /usr/local/lib/
COPY --from=python /usr/local/bin/python3.12 /usr/local/bin/python3.12
COPY --from=python /usr/local/bin/pip* /usr/local/bin/pytest /usr/local/bin/
RUN cd /usr/local/bin && ln -sf python3.12 python3 && ln -sf python3.12 python && ldconfig && python -m pip check
ENV PYTHONPATH=/work/src:/work PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
USER node
FROM $AGENT AS node-agent
COPY --from=js /deps/node_modules /node_modules
ENV PATH=/node_modules/.bin:$PATH
