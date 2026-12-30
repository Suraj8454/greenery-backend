#!/bin/sh
set -e

mkdir -p /app/public/uploads/products /app/public/uploads/website

exec "$@"
