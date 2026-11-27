import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { MongoClient, ObjectId } from "mongodb";

dotenv.config();

const app = express();
const port = Number(process.env.PORT) || 5000;

const ACTIVE_STATUSES = ["Pending", "Confirmed"];
const TIME_FORMAT = /^([01]\d|2[0-3]):[0-5]\d$/;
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

app.use(cors());
app.use(express.json());

async function connectToMongoDB() {
  await client.connect();
  const database = client.db("salonbook");
  salon = database.collection("salon");
  appointments = database.collection("appointments");

  await appointments.createIndex({
    serviceId: 1,
    appointmentDate: 1,
    appointmentStatus: 1,
  });

  console.log("You successfully connected to MongoDB!");
}

app.get("/", (req, res) => {
  res.json({
    message: "SalonBook API is running",
    database: salon ? "connected" : "disconnected",
  });
});

app.get("/services", async (req, res) => {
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

app.post("/services", async (req, res) => {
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

app.delete("/services/:id", async (req, res) => {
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

app.patch("/services/:id/status", async (req, res) => {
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

app.post("/appointments", async (req, res) => {
  try {
    const {
      serviceId,
      appointmentDate,
      startTime,
      endTime,
      message,
      userId,
      userName,
      userEmail,
    } = req.body;

    if (
      !serviceId ||
      !appointmentDate ||
      !startTime ||
      !endTime ||
      !userId
    ) {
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

    if (!TIME_FORMAT.test(startTime) || !TIME_FORMAT.test(endTime)) {
      return res.status(400).json({
        success: false,
        message: "Invalid time format",
      });
    }

    if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
      return res.status(400).json({
        success: false,
        message: "End time must be after start time",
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

    const bookedMinutes = timeToMinutes(endTime) - timeToMinutes(startTime);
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

app.get("/appointments", async (req, res) => {
  try {
    const { userId } = req.query;

    if (!userId) {
      return res.status(400).json({
        success: false,
        message: "userId is required",
      });
    }

    const data = await appointments
      .find({ userId })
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

app.get("/appointments/all", async (req, res) => {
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

app.patch("/appointments/:id/confirm", async (req, res) => {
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

app.patch("/appointments/:id/admin-cancel", async (req, res) => {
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

app.patch("/appointments/:id/cancel", async (req, res) => {
  try {
    const { id } = req.params;
    const { userId } = req.body ?? {};

    if (!ObjectId.isValid(id) || !userId) {
      return res.status(400).json({
        success: false,
        message: "Valid appointment id and userId are required",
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

    if (appointment.userId !== userId) {
      return res.status(403).json({
        success: false,
        message: "You cannot cancel this appointment",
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

connectToMongoDB()
  .then(() => {
    app.listen(port, () => {
      console.log(`Server is running on http://localhost:${port}`);
    });
  })
  .catch((error) => {
    console.error("MongoDB connection failed:", error);
    process.exit(1);
  });