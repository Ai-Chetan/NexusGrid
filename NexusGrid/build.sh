#!/usr/bin/env bash
set -o errexit

echo "📦 Installing dependencies..."
pip install -r requirements.txt

echo "🗄 Applying migrations..."
python manage.py migrate --noinput

echo "🧹 Collecting static files..."
python manage.py collectstatic --noinput

# django-compressor is not a dependency of this project; static compression
# is handled by WhiteNoise/hosting. (Previously this branch silently never ran.)
echo "⏭ Skipping offline compression (django-compressor not installed/configured)."
