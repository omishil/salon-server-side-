import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { MongoClient, ObjectId } from "mongodb";

dotenv.config();

const app = express();
const port = Number(process.env.PORT) || 5000;

const ACTIVE_STATUSES = ["Pending", "Confirmed"];
const TIME_FORMAT = /^([01]\d|2[0-3]):[0-5]\d$/;

function isValidDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function timeToMinutes(time) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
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
    const data = await salon.find({}).toArray();
    res.json({ success: true, count: data.length, data });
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