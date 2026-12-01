const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const mysql = require('mysql2/promise');
const path = require('path');
const Appointment = require('./models/Appointment');
const Schedule = require('./models/Schedule');
const { normalizeAppointmentSchedule, normalizeScheduleWindow } = require('./appointment-validation');

const app = express();
const { EMAIL_PATTERN, isEmailWithinByteLimit, normalizeLoginCredentials, isBcryptPasswordLengthValid, normalizeServicePayload, normalizeFacilityPayload } = require('./validation');

app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
});

if (!process.env.SESSION_SECRET) throw new Error('SESSION_SECRET environment variable is required');

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '../client'), { maxAge: '1d', etag: true }));
app.use(session({
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production'
    }
}));

let pool;

app.get('/api/health', async (req, res) => {
    if (!pool) return res.status(503).json({ status: 'unavailable', service: 'salon-api' });
    try {
        await pool.query('SELECT 1');
        res.json({ status: 'ok', service: 'salon-api' });
    } catch (error) {
        console.error('Health check failed:', error);
        res.status(503).json({ status: 'unavailable', service: 'salon-api' });
    }
});

async function initializeDatabase() {
    pool = await mysql.createPool({
        host: process.env.DB_HOST || 'localhost',
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'salon',
        waitForConnections: true,
        connectionLimit: 10
    });
    console.log('Database connected');
}

initializeDatabase().catch(err => console.error('Database connection failed:', err));

// Fail predictably while database initialization has not produced a pool.
// Keep the health endpoint above this middleware available for diagnostics.
app.use('/api', (req, res, next) => {
    if (!pool) {
        return res.status(503).json({ error: 'Database unavailable' });
    }
    next();
});

app.get('/api/check-auth', async (req, res) => {
    if (req.session.user) {
        res.json({ role: req.session.user.role });
    } else {
        res.status(401).send('Not authenticated');
    }
});

app.post('/api/login', async (req, res) => {
    const credentials = normalizeLoginCredentials(req.body?.email, req.body?.password);
    if (!credentials) {
        return res.status(400).send('Valid email and password required');
    }
    const { email: cleanEmail, password } = credentials;
    try {
        const [rows] = await pool.query('SELECT * FROM users WHERE email = ?', [cleanEmail]);
        if (rows.length === 0) return res.status(401).send('Invalid credentials');
        const user = rows[0];
        let validPassword = false;
        if (typeof user.password === 'string' && user.password.startsWith('$2')) {
            validPassword = await bcrypt.compare(password, user.password);
        } else if (user.password === password) {
            validPassword = true;
            const passwordHash = await bcrypt.hash(password, 12);
            await pool.query('UPDATE users SET password = ? WHERE id = ?', [passwordHash, user.id]);
        }
        if (!validPassword) return res.status(401).send('Invalid credentials');
        req.session.regenerate(err => {
            if (err) {
                console.error('Session regeneration failed:', err);
                return res.status(500).send('Server error');
            }
            req.session.user = { id: user.id, role: user.role };
            res.send('Login successful');
        });
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).send('Server error');
    }
});

app.post('/api/register', async (req, res) => {
    const { name, email, password } = req.body;
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!cleanName || !cleanEmail || typeof password !== 'string') return res.status(400).send('Name, email, and password required');
    if (cleanName.length > 100 || !isEmailWithinByteLimit(cleanEmail) || !EMAIL_PATTERN.test(cleanEmail) || password.length < 8 || !isBcryptPasswordLengthValid(password)) {
        return res.status(400).send('Invalid registration details');
    }
    try {
        const passwordHash = await bcrypt.hash(password, 12);
        await pool.query('INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)', [cleanName, cleanEmail, passwordHash, 'user']);
        res.send('Registration successful');
    } catch (error) {
        console.error('Register error:', error);
        res.status(500).send('Server error');
    }
});

app.post('/api/logout', (req, res) => {
    req.session.destroy(err => {
        if (err) {
            console.error('Logout failed:', err);
            return res.status(500).send('Server error');
        }
        res.clearCookie('connect.sid', { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
        res.send('Logged out');
    });
});

app.get('/api/services', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM services');
        res.json(rows);
    } catch (error) {
        console.error('Error fetching services:', error);
        res.status(500).send('Server error');
    }
});

app.post('/api/services', async (req, res) => {
    if (req.session.user?.role !== 'admin') return res.status(403).send('Forbidden');
    const service = normalizeServicePayload(req.body);
    if (!service) return res.status(400).send('Valid service name and positive price are required');
    const { name, description, price, image } = service;
    try {
        await pool.query('INSERT INTO services (name, description, price, image) VALUES (?, ?, ?, ?)', [name, description, price, image]);
        res.send('Service added');
    } catch (error) {
        console.error('Error adding service:', error);
        res.status(500).send('Server error');
    }
});

app.put('/api/services/:id', async (req, res) => {
    if (req.session.user?.role !== 'admin') return res.status(403).send('Forbidden');
    const service = normalizeServicePayload(req.body);
    if (!service) return res.status(400).send('Valid service name and positive price are required');
    const { name, description, price, image } = service;
    try {
        await pool.query('UPDATE services SET name = ?, description = ?, price = ?, image = ? WHERE id = ?', [name, description, price, image, req.params.id]);
        res.send('Service updated');
    } catch (error) {
        console.error('Error updating service:', error);
        res.status(500).send('Server error');
    }
});

app.delete('/api/services/:id', async (req, res) => {
    if (req.session.user?.role !== 'admin') return res.status(403).send('Forbidden');
    try {
        await pool.query('DELETE FROM services WHERE id = ?', [req.params.id]);
        res.send('Service deleted');
    } catch (error) {
        console.error('Error deleting service:', error);
        res.status(500).send('Server error');
    }
});

app.get('/api/facilities', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT * FROM facilities');
        res.json(rows);
    } catch (error) {
        console.error('Error fetching facilities:', error);
        res.status(500).send('Server error');
    }
});

app.post('/api/facilities', async (req, res) => {
    if (req.session.user?.role !== 'admin') return res.status(403).send('Forbidden');
    const facility = normalizeFacilityPayload(req.body);
    if (!facility) return res.status(400).send('Valid facility details are required');
    const { name, description, image } = facility;
    try {
        await pool.query('INSERT INTO facilities (name, description, image) VALUES (?, ?, ?)', [name, description, image]);
        res.send('Facility added');
    } catch (error) {
        console.error('Error adding facility:', error);
        res.status(500).send('Server error');
    }
});

app.put('/api/facilities/:id', async (req, res) => {
    if (req.session.user?.role !== 'admin') return res.status(403).send('Forbidden');
    const facility = normalizeFacilityPayload(req.body);
    if (!facility) return res.status(400).send('Valid facility details are required');
    const { name, description, image } = facility;
    try {
        await pool.query('UPDATE facilities SET name = ?, description = ?, image = ? WHERE id = ?', [name, description, image, req.params.id]);
        res.send('Facility updated');
    } catch (error) {
        console.error('Error updating facility:', error);
        res.status(500).send('Server error');
    }
});

app.delete('/api/facilities/:id', async (req, res) => {
    if (req.session.user?.role !== 'admin') return res.status(403).send('Forbidden');
    try {
        await pool.query('DELETE FROM facilities WHERE id = ?', [req.params.id]);
        res.send('Facility deleted');
    } catch (error) {
        console.error('Error deleting facility:', error);
        res.status(500).send('Server error');
    }
});

app.get('/api/appointments/user', async (req, res) => {
    if (!req.session.user) return res.status(403).send('Forbidden');
    try {
        const appointments = await Appointment.findByUser(pool, req.session.user.id);
        res.json(appointments);
    } catch (error) {
        console.error('Error fetching user appointments:', error);
        res.status(500).send('Server error');
    }
});

app.get('/api/appointments', async (req, res) => {
    if (!req.session.user || !['staff', 'admin'].includes(req.session.user.role)) return res.status(403).send('Forbidden');
    try {
        const appointments = await Appointment.findAll(pool);
        res.json(appointments);
    } catch (error) {
        console.error('Error fetching appointments:', error);
        res.status(500).send('Server error');
    }
});

app.post('/api/appointments', async (req, res) => {
    if (!req.session.user) return res.status(403).send('Forbidden');
    const { serviceIds, date, time } = req.body;
    const schedule = normalizeAppointmentSchedule(date, time);
    if (!Array.isArray(serviceIds) || serviceIds.length === 0 || !schedule) {
        return res.status(400).send('A non-empty service ID array, valid date (YYYY-MM-DD), and time (HH:MM) are required');
    }
    const normalizedServiceIds = serviceIds.map(Number);
    if (normalizedServiceIds.some((serviceId) => !Number.isSafeInteger(serviceId) || serviceId <= 0)) {
        return res.status(400).send('Service IDs must be positive integers');
    }
    try {
        await Appointment.createMany(pool, normalizedServiceIds.map((serviceId) => ({
            user_id: req.session.user.id,
            service_id: serviceId,
            date: schedule.date,
            time: schedule.time
        })));
        res.status(201).send('Appointment created');
    } catch (error) {
        console.error('Error creating appointment:', error);
        res.status(500).send('Error creating appointment');
    }
});

app.put('/api/appointments/:id', async (req, res) => {
    if (!req.session.user) return res.status(403).send('Forbidden');
    const { date, time } = req.body;
    const schedule = normalizeAppointmentSchedule(date, time);
    if (!schedule) return res.status(400).send('Valid date (YYYY-MM-DD) and time (HH:MM) are required');
    try {
        const isStaff = ['staff', 'admin'].includes(req.session.user.role);
        const updated = await Appointment.update(pool, req.params.id, {
            date: schedule.date,
            time: schedule.time,
            user_id: isStaff ? null : req.session.user.id
        });
        if (!updated) return res.status(404).send('Appointment not found');
        res.send('Appointment updated');
    } catch (error) {
        console.error('Error updating appointment:', error);
        res.status(500).send('Server error');
    }
});

app.delete('/api/appointments/:id', async (req, res) => {
    if (!req.session.user) return res.status(403).send('Forbidden');
    const { reason } = req.body;
    const cleanReason = typeof reason === 'string' ? reason.trim() : '';
    if (!cleanReason) return res.status(400).send('Cancellation reason required');
    try {
        const cancelled = await Appointment.cancel(pool, req.params.id, req.session.user.id, cleanReason);
        if (!cancelled) return res.status(404).send('Appointment not found');
        res.send('Appointment cancelled');
    } catch (error) {
        console.error('Error cancelling appointment:', error);
        res.status(500).send('Server error');
    }
});

app.get('/api/statistics', async (req, res) => {
    if (!req.session.user || !['staff', 'admin'].includes(req.session.user.role)) return res.status(403).send('Forbidden');
    try {
        const stats = await Appointment.getStatistics(pool);
        res.json(stats);
    } catch (error) {
        console.error('Error fetching statistics:', error);
        res.status(500).send('Server error');
    }
});

app.get('/api/users', async (req, res) => {
    if (!req.session.user || !['staff', 'admin'].includes(req.session.user.role)) return res.status(403).send('Forbidden');
    try {
        const [rows] = await pool.query('SELECT id, name, email, role, active FROM users');
        res.json(rows);
    } catch (error) {
        console.error('Error fetching users:', error);
        res.status(500).send('Server error');
    }
});

app.get('/api/users/staff', async (req, res) => {
    if (req.session.user?.role !== 'admin') return res.status(403).send('Forbidden');
    try {
        const [rows] = await pool.query('SELECT id, name, email, role FROM users WHERE role = ?', ['staff']);
        res.json(rows);
    } catch (error) {
        console.error('Error fetching staff:', error);
        res.status(500).send('Server error');
    }
});

app.put('/api/users/:id/status', async (req, res) => {
    if (req.session.user?.role !== 'staff') return res.status(403).send('Forbidden');
    const { active } = req.body;
    try {
        await pool.query('UPDATE users SET active = ? WHERE id = ?', [active, req.params.id]);
        res.send('User status updated');
    } catch (error) {
        console.error('Error updating user status:', error);
        res.status(500).send('Server error');
    }
});

app.delete('/api/users/:id', async (req, res) => {
    if (req.session.user?.role !== 'admin') return res.status(403).send('Forbidden');
    try {
        await pool.query('DELETE FROM users WHERE id = ?', [req.params.id]);
        res.send('User deleted');
    } catch (error) {
        console.error('Error deleting user:', error);
        res.status(500).send('Server error');
    }
});

app.get('/api/slots', async (req, res) => {
    const { date } = req.query;
    const normalizedDate = normalizeAppointmentSchedule(date, '00:00');
    if (!normalizedDate) return res.status(400).send('Valid date (YYYY-MM-DD) is required');
    try {
        const slots = await Schedule.generateSlots(pool, normalizedDate.date);
        res.json(slots);
    } catch (error) {
        console.error('Error fetching slots:', error);
        res.status(500).send('Error fetching slots');
    }
});

app.post('/api/schedule', async (req, res) => {
    if (!req.session.user || !['staff', 'admin'].includes(req.session.user.role)) return res.status(403).send('Forbidden');
    const { date, startTime, endTime, isHoliday } = req.body;
    const schedule = normalizeScheduleWindow(date, startTime, endTime, isHoliday);
    if (!schedule) {
        return res.status(400).send('A valid date, increasing same-day time window, and holiday flag are required');
    }
    try {
        await Schedule.create(pool, {
            date: schedule.date,
            start_time: schedule.startTime,
            end_time: schedule.endTime,
            is_holiday: schedule.isHoliday,
        });
        res.send('Schedule created');
    } catch (error) {
        console.error('Error creating schedule:', error);
        res.status(500).send('Server error');
    }
});

app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, '../client', 'home.html'));
});

app.listen(3000, () => {
    console.log('Server running on port 3000');
});