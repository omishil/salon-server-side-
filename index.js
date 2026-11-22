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