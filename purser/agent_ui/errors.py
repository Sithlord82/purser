class RequestError(Exception):
    """A request could not be completed, with a message safe for the caller."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
