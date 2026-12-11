const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isEmailWithinByteLimit(email) {
    return typeof email === 'string' && Buffer.byteLength(email, 'utf8') <= 254;
}

function isBcryptPasswordLengthValid(password) {
    return typeof password === 'string' && Buffer.byteLength(password, 'utf8') <= 72;
}

function normalizeLoginCredentials(email, password) {
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (
        !cleanEmail ||
        !isEmailWithinByteLimit(cleanEmail) ||
        !EMAIL_PATTERN.test(cleanEmail) ||
        typeof password !== 'string' ||
        password.length === 0 ||
        !isBcryptPasswordLengthValid(password)
    ) {
        return null;
    }

    return { email: cleanEmail, password };
}

module.exports = {
    EMAIL_PATTERN,
    isEmailWithinByteLimit,
    isBcryptPasswordLengthValid,
    normalizeLoginCredentials,
    normalizeServicePayload,
    normalizeFacilityPayload,
};

function normalizeServicePayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;

    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    const description = payload.description == null
        ? ''
        : typeof payload.description === 'string' ? payload.description.trim() : null;
    const rawPrice = typeof payload.price === 'string' ? payload.price.trim() : payload.price;
    const pricePattern = /^(?:\d+(?:\.\d*)?|\.\d+)$/;
    const price = typeof rawPrice === 'number'
        ? rawPrice
        : typeof rawPrice === 'string' && pricePattern.test(rawPrice) ? Number(rawPrice) : Number.NaN;
    const rawImage = typeof payload.image === 'string' ? payload.image.trim() : payload.image;
    const image = rawImage == null || rawImage === ''
        ? null
        : typeof rawImage === 'string' && rawImage.length <= 2048 ? rawImage : undefined;

    if (
        !name ||
        name.length > 100 ||
        description === null ||
        description.length > 2000 ||
        !Number.isFinite(price) ||
        price <= 0 ||
        image === undefined
    ) {
        return null;
    }

    if (image !== null) {
        try {
            const parsedImage = new URL(image, 'https://salon.invalid');
            if (!['http:', 'https:'].includes(parsedImage.protocol)) return null;
        } catch {
            return null;
        }
    }

    return { name, description, price, image };
}

function normalizeFacilityPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;

    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    const description = payload.description == null
        ? ''
        : typeof payload.description === 'string' ? payload.description.trim() : null;
    const rawImage = typeof payload.image === 'string' ? payload.image.trim() : payload.image;
    const image = rawImage == null || rawImage === ''
        ? null
        : typeof rawImage === 'string' && rawImage.length <= 2048 ? rawImage : undefined;

    if (!name || name.length > 100 || description === null || description.length > 2000 || image === undefined) {
        return null;
    }

    if (image !== null) {
        try {
            const parsedImage = new URL(image, 'https://salon.invalid');
            if (!['http:', 'https:'].includes(parsedImage.protocol)) return null;
        } catch {
            return null;
        }
    }

    return { name, description, image };
}
