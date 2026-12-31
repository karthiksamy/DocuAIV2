FROM nvidia/cuda:12.4.1-cudnn-runtime-ubuntu22.04

ENV DEBIAN_FRONTEND=noninteractive
ENV PIP_NO_CACHE_DIR=0

RUN apt-get update && apt-get install -y --no-install-recommends \
        python3.10 python3-pip python3.10-dev build-essential \
        libgl1 libglib2.0-0 libgomp1 \
        ca-certificates \
    && update-ca-certificates \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

RUN update-alternatives --install /usr/bin/python python /usr/bin/python3.10 1 \
 && update-alternatives --install /usr/bin/python3 python3 /usr/bin/python3.10 1

# surya-ocr 0.16.7 requires torch >= 2.7
RUN pip install --upgrade pip && \
    pip install torch==2.7.1+cu126 torchvision==0.22.1+cu126 \
        --index-url https://download.pytorch.org/whl/cu126 --no-deps

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt && \
    pip install torch==2.7.1+cu126 torchvision==0.22.1+cu126 \
        --index-url https://download.pytorch.org/whl/cu126 \
        --no-deps --force-reinstall

COPY main.py .
EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
