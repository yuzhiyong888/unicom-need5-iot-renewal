"""Local roadshow on a trusted LAN. Existing datasets are preserved."""
import os
import uvicorn

if __name__=="__main__":
    from backend.dialogue import use_local_config
    use_local_config()

if __name__ == "__main__":
    os.environ["DEMO_PORT"] = "8025"
    os.environ["DEMO_500K"] = "1"
    uvicorn.run("backend.app:app", host="0.0.0.0", port=8025, access_log=False)
