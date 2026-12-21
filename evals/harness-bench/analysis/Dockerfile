FROM node:22.19.0@sha256:afff6d8c97964a438d2e6a9c96509367e45d8bf93f790ad561a1eaea926303d9
ENV DEBIAN_FRONTEND=noninteractive OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
	apt-get -o Acquire::Retries=3 update && apt-get install -y --no-install-recommends \
	r-base-core r-cran-lme4 r-cran-lmertest r-cran-pbkrtest r-cran-jsonlite && \
	dpkg-query -W > /opt/versions.tsv && rm -rf /var/lib/apt/lists/*
COPY packages.lock /opt/packages.lock
RUN dpkg-query -W $(cut -f 1 /opt/packages.lock) | cmp - /opt/packages.lock
USER node
ENTRYPOINT ["Rscript", "--vanilla"]
