import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { MongoClient, ObjectId } from "mongodb";
import Stripe from "stripe";

dotenv.config();

const app = express();
const port = Number(process.env.PORT) || 5000;
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const ACTIVE_STATUSES = ["Pending", "Confirmed"];
const TIME_SLOTS = [
  "09:00",
  "10:00",
  "11:00",
  "12:00",
  "13:00",
  "14:00",
  "15:00",
  "16:00",
  "17:00",
];
const SERVICE_CATEGORIES = [
  "Haircut & Styling",
  "Hair Coloring",
  "Hair Treatment",
  "Facial & Skincare",
  "Makeup",
  "Manicure & Pedicure",
  "Spa & Massage",
];
const SERVICE_STATUSES = ["Active", "Inactive"];

function isValidDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function timeToMinutes(time) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function minutesToTime(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function isValidHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const client = new MongoClient(`mongodb://${process.env.MONGODB_USER}:${process.env.MONGODB_PASS}@ac-ch9spka-shard-00-00.7txgedk.mongodb.net:27017,ac-ch9spka-shard-00-01.7txgedk.mongodb.net:27017,ac-ch9spka-shard-00-02.7txgedk.mongodb.net:27017/?ssl=true&replicaSet=atlas-zkkuu9-shard-0&authSource=admin`);

let salon;
let appointments;
let transactions;
let sessions;
let users;

async function stripeWebhookHandler(req, res) {
  const signature = req.headers["stripe-signature"];

  if (!process.env.STRIPE_WEBHOOK_SECRET) {
    console.error("STRIPE_WEBHOOK_SECRET is not configured");
    return res.status(500).send("Webhook secret is not configured");
  }

  let event;

  try {
    event = stripe.webhooks.constructEvent(
      req.body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET,
    );
  } catch (error) {
    console.error("Webhook signature error:", error.message);
    return res.status(400).send("Invalid webhook signature");
  }

  try {
    if (
      event.type === "checkout.session.completed" ||
      event.type === "checkout.session.async_payment_succeeded"
    ) {
      const session = event.data.object;

      if (
        session.payment_status === "paid" ||
        session.payment_status === "no_payment_required"
      ) {
        const metadata = session.metadata ?? {};
        const appointmentId = metadata.appointmentId || "";
        const paymentUserId = metadata.userId || "";
        const now = new Date();
        const paymentIntent = session.payment_intent;

        await transactions.updateOne(
          { sessionId: session.id },
          {
            $set: {
              paymentIntentId:
                typeof paymentIntent === "string"
                  ? paymentIntent
                  : paymentIntent?.id ?? null,
              appointmentId:
                appointmentId && ObjectId.isValid(appointmentId)
                  ? new ObjectId(appointmentId)
                  : null,
              userId: paymentUserId,
              userName:
                metadata.userName || session.customer_details?.name || "",
              userEmail:
                metadata.userEmail || session.customer_details?.email || "",
              userPhone:
                metadata.userPhone || session.customer_details?.phone || "",
              userRole: metadata.userRole || "customer",
              customerName: session.customer_details?.name || "",
              customerEmail: session.customer_details?.email || "",
              amountTotal: session.amount_total,
              currency: session.currency,
              status: session.status,
              paymentStatus: session.payment_status,
              updatedAt: now,
            },
            $setOnInsert: {
              sessionId: session.id,
              createdAt: now,
            },
          },
          { upsert: true },
        );

        if (
          appointmentId &&
          ObjectId.isValid(appointmentId) &&
          paymentUserId
        ) {
          await appointments.updateOne(
            {
              _id: new ObjectId(appointmentId),
              userId: paymentUserId,
              appointmentStatus: "Confirmed",
              paymentStatus: { $ne: "Paid" },
            },
            {
              $set: {
                paymentStatus: "Paid",
                updatedAt: now,
              },
            },
          );
        }
      }
    }

    if (event.type === "checkout.session.async_payment_failed") {
      const session = event.data.object;

      await transactions.updateOne(
        { sessionId: session.id, paymentStatus: { $ne: "paid" } },
        {
          $set: {
            status: session.status,
            paymentStatus: session.payment_status,
            updatedAt: new Date(),
          },
        },
      );
    }

    return res.status(200).json({ received: true });
  } catch (error) {
    console.error("Webhook processing error:", error);
    return res.status(500).json({ message: "Webhook processing failed" });
  }
}

app.use(cors());

let databaseReady = null;

async function ensureDatabase() {
  if (!databaseReady) {
    databaseReady = connectToMongoDB();
  }

  return databaseReady;
}

// Connect (once) before any route needs the database. This runs per request
// on serverless platforms and is cached for the local long-running server.
app.use(async (req, res, next) => {
  try {
    await ensureDatabase();
    next();
  } catch (error) {
    console.error("MongoDB connection failed:", error);
    res.status(500).json({
      success: false,
      message: "Database unavailable",
    });
  }
});

app.post(
  "/stripe/webhook",
  express.raw({ type: "application/json" }),
  stripeWebhookHandler,
);

app.use(express.json());

async function connectToMongoDB() {
  await client.connect();
  const database = client.db("salonbook");
  salon = database.collection("salon");
  appointments = database.collection("appointments");
  transactions = database.collection("transactions");
  sessions = database.collection("session");
  users = database.collection("user");

  await appointments.createIndex({
    serviceId: 1,
    appointmentDate: 1,
    appointmentStatus: 1,
  });

  await transactions.createIndex({ sessionId: 1 }, { unique: true });

  console.log("You successfully connected to MongoDB!");
}

app.get("/", (req, res) => {
  res.json({
    message: "SalonBook API is running",
    database: salon ? "connected" : "disconnected",
  });
});

function mylogger(req, res, next) {
  console.log(req.url);
  next();
}

async function verifytoken(req, res, next) {
  try {
    const token = req.headers.authorization?.split(" ")[1];

    if (!token) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const session = await sessions.findOne({ token });

    if (!session || new Date(session.expiresAt) <= new Date()) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    if (!ObjectId.isValid(session.userId)) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const user = await users.findOne({ _id: new ObjectId(session.userId) });

    if (!user) {
      return res.status(401).json({ success: false, message: "Unauthorized" });
    }

    const banActive =
      Boolean(user.banned) &&
      (!user.banExpires || new Date(user.banExpires) > new Date());

    if (banActive) {
      return res.status(403).json({
        success: false,
        message: "Your account has been blocked.",
      });
    }

    req.session = session;
    req.user = {
      id: session.userId.toString(),
      name: user.name ?? "",
      email: user.email ?? "",
      role: user.role ?? "customer",
    };

    next();
  } catch {
    return res.status(500).json({
      success: false,
      message: "Authentication failed",
    });
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    const role = req.user?.role ?? "customer";

    if (!allowedRoles.includes(role)) {
      return res.status(403).json({ success: false, message: "Forbidden" });
    }

    next();
  };
}

const requireAdmin = requireRole("admin");
const requireCustomer = requireRole("customer");

app.get("/services", mylogger, async (req, res) => {
  try {
    const filter = {};
    const { status } = req.query;

    if (typeof status === "string" && status) {
      filter.status = {
        $regex: `^${escapeRegex(status)}$`,
        $options: "i",
      };
    }

    const data = await salon.find(filter).toArray();
    res.json({ success: true, count: data.length, data });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post("/services", verifytoken, requireAdmin, async (req, res) => {
  try {
    const body = req.body ?? {};
    const serviceName =
      typeof body.serviceName === "string" ? body.serviceName.trim() : "";
    const category = typeof body.category === "string" ? body.category.trim() : "";
    const description =
      typeof body.description === "string" ? body.description.trim() : "";
    const image = typeof body.image === "string" ? body.image.trim() : "";
    const status =
      body.status === undefined || body.status === "" ? "Active" : body.status;
    const price = Number(body.price);
    const duration = Number(body.duration);

    const errors = [];
    if (!serviceName) errors.push("serviceName is required");
    if (!SERVICE_CATEGORIES.includes(category))
      errors.push("serviceCategory must be a supported category");
    if (!description) errors.push("description is required");
    if (!body.price || !Number.isFinite(price) || price <= 0)
      errors.push("price must be greater than 0");
    if (
      !body.duration ||
      !Number.isFinite(duration) ||
      duration <= 0 ||
      !Number.isInteger(duration)
    )
      errors.push("duration must be a whole number of minutes greater than 0");
    if (!isValidHttpUrl(image)) errors.push("image must be a valid http(s) URL");
    if (!SERVICE_STATUSES.includes(status))
      errors.push("status must be Active or Inactive");

    if (errors.length > 0) {
      return res.status(400).json({
        success: false,
        message: `${errors.join(". ")}.`,
      });
    }

    const service = {
      serviceName,
      category,
      description,
      price,
      duration,
      image,
      status,
      createdAt: new Date().toISOString(),
    };

    const result = await salon.insertOne(service);
    res.status(201).json({
      success: true,
      data: { _id: result.insertedId, ...service },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.delete("/services/:id", verifytoken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid serviceId",
      });
    }

    const deleted = await salon.findOneAndDelete({ _id: new ObjectId(id) });

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: "Service not found",
      });
    }

    res.json({
      success: true,
      message: "Service deleted",
      data: { _id: deleted._id },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.patch("/services/:id/status", verifytoken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const status = typeof req.body?.status === "string" ? req.body.status : "";

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid serviceId",
      });
    }

    if (!SERVICE_STATUSES.includes(status)) {
      return res.status(400).json({
        success: false,
        message: "status must be Active or Inactive",
      });
    }

    const updated = await salon.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { status } },
      { returnDocument: "after" },
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: "Service not found",
      });
    }

    res.json({
      success: true,
      message: `Service marked ${status}`,
      data: updated,
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get("/appointments/availability", async (req, res) => {
  try {
    const { serviceId, date } = req.query;

    if (
      !serviceId ||
      !date ||
      !ObjectId.isValid(serviceId) ||
      !isValidDate(date)
    ) {
      return res.status(400).json({
        success: false,
        message: "Valid serviceId and date are required",
      });
    }

    const booked = await appointments
      .find(
        {
          serviceId: new ObjectId(serviceId),
          appointmentDate: date,
          appointmentStatus: { $in: ACTIVE_STATUSES },
        },
        {
          projection: {
            startTime: 1,
            endTime: 1,
            _id: 0,
          },
        },
      )
      .sort({ startTime: 1 })
      .toArray();

    res.json({
      success: true,
      booked,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.post("/appointments", verifytoken, requireCustomer, async (req, res) => {
  try {
    const { serviceId, appointmentDate, startTime, message } = req.body ?? {};

    const userId = req.user.id;
    const userName = req.user.name;
    const userEmail = req.user.email;

    if (!serviceId || !appointmentDate || !startTime) {
      return res.status(400).json({
        success: false,
        message: "Missing required appointment fields",
      });
    }

    if (!ObjectId.isValid(serviceId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid serviceId",
      });
    }

    if (!isValidDate(appointmentDate)) {
      return res.status(400).json({
        success: false,
        message: "Invalid appointment date",
      });
    }

    if (!TIME_SLOTS.includes(startTime)) {
      return res.status(400).json({
        success: false,
        message: "Choose a valid time slot",
      });
    }

    const serviceObjectId = new ObjectId(serviceId);

    const service = await salon.findOne({ _id: serviceObjectId });

    if (!service) {
      return res.status(404).json({
        success: false,
        message: "Service not found",
      });
    }

    if (String(service.status).toLowerCase() !== "active") {
      return res.status(409).json({
        success: false,
        message: "This service is not available for booking",
      });
    }

    const serviceDuration = Number(service.duration);

    if (!Number.isFinite(serviceDuration) || serviceDuration <= 0) {
      return res.status(400).json({
        success: false,
        message: "This service has an invalid duration",
      });
    }

    const endTime = minutesToTime(
      timeToMinutes(startTime) + serviceDuration,
    );

    const overlappingAppointment = await appointments.findOne({
      serviceId: serviceObjectId,
      appointmentDate,
      appointmentStatus: { $in: ACTIVE_STATUSES },
      $and: [
        { startTime: { $lt: endTime } },
        { endTime: { $gt: startTime } },
      ],
    });

    if (overlappingAppointment) {
      return res.status(409).json({
        success: false,
        message: "This time overlaps an existing appointment",
      });
    }

    const bookedMinutes = serviceDuration;
    const hourlyRate = service.price;
    const calculatedPrice = Math.round((hourlyRate * bookedMinutes) / 60);

    const now = new Date();

    const appointment = {
      serviceId: serviceObjectId,
      serviceName: service.serviceName,
      category: service.category,
      price: calculatedPrice,
      hourlyRate,
      bookedMinutes,
      duration: service.duration,
      userId,
      userName: userName || "",
      userEmail: userEmail || "",
      appointmentDate,
      startTime,
      endTime,
      message: message || "",
      appointmentStatus: "Pending",
      paymentStatus: "Unpaid",
      createdAt: now,
      updatedAt: now,
    };

    const result = await appointments.insertOne(appointment);

    res.status(201).json({
      success: true,
      data: {
        id: result.insertedId,
        ...appointment,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.get("/appointments", verifytoken, async (req, res) => {
  try {
    const isAdmin = req.user.role === "admin";
    const queryUserId =
      typeof req.query.userId === "string" ? req.query.userId : "";
    const userId = isAdmin ? queryUserId : req.user.id;
    const filter = userId ? { userId } : {};

    const data = await appointments
      .find(filter)
      .sort({ appointmentDate: -1, startTime: -1 })
      .toArray();

    res.json({
      success: true,
      count: data.length,
      data,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.get("/appointments/all", verifytoken, requireAdmin, async (req, res) => {
  try {
    const data = await appointments.find({}).sort({ createdAt: -1 }).toArray();

    res.json({
      success: true,
      count: data.length,
      data,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.patch("/appointments/:id/confirm", verifytoken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid appointment id",
      });
    }

    const objectId = new ObjectId(id);
    const appointment = await appointments.findOne({ _id: objectId });

    if (!appointment) {
      return res.status(404).json({
        success: false,
        message: "Appointment not found",
      });
    }

    if (appointment.appointmentStatus !== "Pending") {
      return res.status(409).json({
        success: false,
        message: "Only pending appointments can be confirmed",
      });
    }

    const updated = await appointments.findOneAndUpdate(
      { _id: objectId, appointmentStatus: "Pending" },
      {
        $set: {
          appointmentStatus: "Confirmed",
          paymentStatus: "Unpaid",
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: "Only pending appointments can be confirmed",
      });
    }

    res.json({
      success: true,
      message: "Appointment confirmed",
      data: updated,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.patch("/appointments/:id/admin-cancel", verifytoken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid appointment id",
      });
    }

    const objectId = new ObjectId(id);
    const appointment = await appointments.findOne({ _id: objectId });

    if (!appointment) {
      return res.status(404).json({
        success: false,
        message: "Appointment not found",
      });
    }

    if (appointment.paymentStatus === "Paid") {
      return res.status(409).json({
        success: false,
        message: "Paid appointments cannot be cancelled",
      });
    }

    if (!ACTIVE_STATUSES.includes(appointment.appointmentStatus)) {
      return res.status(409).json({
        success: false,
        message: "Only pending or confirmed appointments can be cancelled",
      });
    }

    const updated = await appointments.findOneAndUpdate(
      { _id: objectId, appointmentStatus: { $in: ACTIVE_STATUSES } },
      {
        $set: {
          appointmentStatus: "Cancelled",
          updatedAt: new Date(),
        },
      },
      { returnDocument: "after" },
    );

    if (!updated) {
      return res.status(409).json({
        success: false,
        message: "Only pending or confirmed appointments can be cancelled",
      });
    }

    res.json({
      success: true,
      message: "Appointment cancelled",
      data: updated,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.patch("/appointments/:id/cancel", verifytoken, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;
    const isAdmin = req.user.role === "admin";

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "A valid appointment id is required",
      });
    }

    const objectId = new ObjectId(id);
    const appointment = await appointments.findOne({ _id: objectId });

    if (!appointment) {
      return res.status(404).json({
        success: false,
        message: "Appointment not found",
      });
    }

    if (!isAdmin && appointment.userId !== userId) {
      return res.status(403).json({
        success: false,
        message: "You cannot cancel this appointment",
      });
    }

    if (!isAdmin && appointment.appointmentStatus !== "Pending") {
      return res.status(409).json({
        success: false,
        message: "Only pending appointments can be cancelled",
      });
    }

    if (appointment.appointmentStatus !== "Cancelled") {
      await appointments.updateOne(
        { _id: objectId },
        {
          $set: {
            appointmentStatus: "Cancelled",
            updatedAt: new Date(),
          },
        },
      );
    }

    const updated = await appointments.findOne({ _id: objectId });

    res.json({
      success: true,
      data: updated,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.post("/payments", verifytoken, async (req, res) => {
  try {
    const body = req.body ?? {};
    const sessionId =
      typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const userId = req.user.id;

    if (!sessionId) {
      return res.status(400).json({
        success: false,
        message: "sessionId is required",
      });
    }

    const markAppointmentPaid = async (appointmentId, ownerUserId) => {
      if (!appointmentId || !ownerUserId || !ObjectId.isValid(appointmentId)) {
        return;
      }

      await appointments.updateOne(
        {
          _id: new ObjectId(appointmentId),
          userId: ownerUserId,
          appointmentStatus: "Confirmed",
          paymentStatus: { $ne: "Paid" },
        },
        {
          $set: {
            paymentStatus: "Paid",
            updatedAt: new Date(),
          },
        },
      );
    };

    const existing = await transactions.findOne({ sessionId });

    if (existing) {
      if (userId && existing.userId && existing.userId !== userId) {
        return res.status(403).json({
          success: false,
          message: "This payment does not belong to this user",
        });
      }

      if (existing.appointmentId) {
        await markAppointmentPaid(
          existing.appointmentId.toString(),
          existing.userId,
        );
      }

      return res.json({
        success: true,
        duplicate: true,
        data: existing,
      });
    }

    const checkoutSession = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ["payment_intent"],
    });

    if (checkoutSession.status !== "complete") {
      return res.status(409).json({
        success: false,
        message: "Payment session is not complete",
      });
    }

    if (
      checkoutSession.payment_status !== "paid" &&
      checkoutSession.payment_status !== "no_payment_required"
    ) {
      return res.status(409).json({
        success: false,
        message: "Payment has not been completed",
      });
    }

    const metadata = checkoutSession.metadata ?? {};
    const sessionUserId = metadata.userId || "";
    const paymentUserId = sessionUserId || userId;

    if (!paymentUserId) {
      return res.status(400).json({
        success: false,
        message: "A signed-in user is required",
      });
    }

    if (sessionUserId && userId && sessionUserId !== userId) {
      return res.status(403).json({
        success: false,
        message: "This payment does not belong to this user",
      });
    }

    const appointmentId = metadata.appointmentId || "";

    if (appointmentId) {
      if (!ObjectId.isValid(appointmentId)) {
        return res.status(400).json({
          success: false,
          message: "Invalid appointmentId",
        });
      }

      const appointment = await appointments.findOne({
        _id: new ObjectId(appointmentId),
      });

      if (!appointment) {
        return res.status(404).json({
          success: false,
          message: "Appointment not found",
        });
      }

      if (appointment.userId !== paymentUserId) {
        return res.status(403).json({
          success: false,
          message: "This appointment does not belong to this user",
        });
      }

      if (appointment.appointmentStatus !== "Confirmed") {
        return res.status(409).json({
          success: false,
          message: "Only confirmed appointments can be paid",
        });
      }

      if (appointment.paymentStatus === "Paid") {
        return res.status(409).json({
          success: false,
          message: "This appointment has already been paid",
        });
      }
    }

    const now = new Date();
    const paymentIntent = checkoutSession.payment_intent;

    const payment = {
      sessionId,
      paymentIntentId:
        typeof paymentIntent === "string"
          ? paymentIntent
          : paymentIntent?.id ?? null,
      appointmentId: appointmentId ? new ObjectId(appointmentId) : null,
      userId: paymentUserId,
      userName:
        metadata.userName || checkoutSession.customer_details?.name || "",
      userEmail:
        metadata.userEmail || checkoutSession.customer_details?.email || "",
      userPhone:
        metadata.userPhone || checkoutSession.customer_details?.phone || "",
      userRole: metadata.userRole || "customer",
      customerName: checkoutSession.customer_details?.name || "",
      customerEmail: checkoutSession.customer_details?.email || "",
      amountTotal: checkoutSession.amount_total,
      currency: checkoutSession.currency,
      status: checkoutSession.status,
      paymentStatus: checkoutSession.payment_status,
      createdAt: now,
      updatedAt: now,
    };

    const result = await transactions.updateOne(
      { sessionId },
      { $setOnInsert: payment },
      { upsert: true },
    );

    if (result.upsertedCount === 0) {
      const saved = await transactions.findOne({ sessionId });

      if (saved?.appointmentId) {
        await markAppointmentPaid(saved.appointmentId.toString(), saved.userId);
      }

      return res.json({
        success: true,
        duplicate: true,
        data: saved,
      });
    }

    if (appointmentId) {
      await markAppointmentPaid(appointmentId, paymentUserId);
    }

    const saved = await transactions.findOne({ sessionId });

    return res.status(201).json({
      success: true,
      duplicate: false,
      data: saved,
    });
  } catch (error) {
    if (error?.code === 11000) {
      const sessionId =
        typeof req.body?.sessionId === "string" ? req.body.sessionId : "";
      const existing = sessionId
        ? await transactions.findOne({ sessionId })
        : null;

      return res.json({
        success: true,
        duplicate: true,
        data: existing,
      });
    }

    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

export default app;

if (!process.env.VERCEL) {
  ensureDatabase()
    .then(() => {
      app.listen(port, () => {
        console.log(`Server is running on http://localhost:${port}`);
      });
    })
    .catch((error) => {
      console.error("MongoDB connection failed:", error);
      process.exit(1);
    });
}